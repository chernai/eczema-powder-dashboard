export interface Purchase {
  name: string
  amount: number
}

export interface ShopifyDay {
  date: string
  revenue: number
  newRevenue: number
  repeatRevenue: number
  orders: number
  newOrders: number
  repeatOrders: number
  newPurchases: Purchase[]
  repeatPurchases: Purchase[]
}

export interface ShopifyMetrics {
  total_revenue: number
  total_new_revenue: number
  total_repeat_revenue: number
  total_orders: number
  total_new_orders: number
  total_repeat_orders: number
  daily: ShopifyDay[]
}

interface RawOrder {
  id: number
  total_price: string
  created_at: string
  customer: {
    id: number
    orders_count?: number
    first_name?: string | null
    last_name?: string | null
    email?: string | null
  } | null
}

function purchaserName(customer: RawOrder['customer']): string {
  if (!customer) return 'Guest'
  const name = [customer.first_name, customer.last_name].filter(Boolean).join(' ').trim()
  if (name) return name
  if (customer.email) return customer.email.split('@')[0]
  return 'Guest'
}

// Shopify REST allows ~2 requests/second; bursting past it returns 429.
// Retry on 429, honoring the Retry-After header, so the per-customer
// lookups below can't sink the whole request.
async function shopifyFetch(url: string, token: string): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, {
      headers: { 'X-Shopify-Access-Token': token },
      cache: 'no-store',
    })
    if (res.status !== 429 || attempt >= 6) return res
    const retryAfter = parseFloat(res.headers.get('Retry-After') ?? '1')
    await new Promise((r) => setTimeout(r, Math.max(retryAfter, 0.5) * 1000))
  }
}

// Find each customer's lifetime-earliest order id (across all time, not just
// the requested window) so we can tell which of their orders was their first.
//
// This used to be one REST call per customer (orders.json?customer_id=X),
// which is fine for a week of data but falls over on a wide custom range:
// a full year can have 300+ repeat customers, and at Shopify's ~2 req/sec
// REST ceiling that's 3+ minutes of sequential calls — long past Vercel's
// function timeout, which is what made wide custom ranges freeze.
//
// GraphQL lets us batch many customers into a single HTTP request via
// aliases, using the root `orders` connection filtered by `customer_id:`
// (not the `customer` field, which needs a `read_customers` scope we don't
// have) so 300+ customers collapse into 1-2 requests instead of 300+.
// `first: 5` per customer (not 1) is defensive: Shopify's `sortKey` ordering
// has been unreliable enough elsewhere in this API that we still take the
// min by created_at client-side rather than trusting edge 0 is the earliest.
async function shopifyGraphQL(
  query: string,
  store: string,
  token: string
): Promise<any> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`https://${store}/admin/api/2024-01/graphql.json`, {
      method: 'POST',
      headers: {
        'X-Shopify-Access-Token': token,
        'Content-Type': 'application/json',
      },
      cache: 'no-store',
      body: JSON.stringify({ query }),
    })
    if (res.status === 429 && attempt < 6) {
      const retryAfter = parseFloat(res.headers.get('Retry-After') ?? '1')
      await new Promise((r) => setTimeout(r, Math.max(retryAfter, 0.5) * 1000))
      continue
    }
    if (!res.ok) {
      const body = await res.text()
      throw new Error(`Shopify GraphQL API ${res.status}: ${body}`)
    }
    const json = await res.json()
    const throttled = json.errors?.some(
      (e: any) => e.extensions?.code === 'THROTTLED'
    )
    if (throttled && attempt < 6) {
      await new Promise((r) => setTimeout(r, 1000))
      continue
    }
    if (json.errors) {
      throw new Error(`Shopify GraphQL API error: ${JSON.stringify(json.errors)}`)
    }
    return json
  }
}

// Conservative batch size — observed ~3 query-cost points per aliased
// sub-query against a 2000-point budget, so 200/batch (~600 points) leaves
// plenty of headroom even for customers with unusually long order histories.
const GRAPHQL_LOOKUP_BATCH_SIZE = 200

async function fetchEarliestOrderIdsBatch(
  customerIds: number[],
  store: string,
  token: string
): Promise<Map<number, number | null>> {
  const result = new Map<number, number | null>()

  for (let i = 0; i < customerIds.length; i += GRAPHQL_LOOKUP_BATCH_SIZE) {
    const chunk = customerIds.slice(i, i + GRAPHQL_LOOKUP_BATCH_SIZE)
    const alias = (idx: number) => `o${idx}`
    const query =
      'query {\n' +
      chunk
        .map(
          (id, idx) =>
            `${alias(idx)}: orders(first: 5, sortKey: CREATED_AT, query: "customer_id:${id}") { edges { node { legacyResourceId createdAt } } }`
        )
        .join('\n') +
      '\n}'

    const json = await shopifyGraphQL(query, store, token)

    chunk.forEach((id, idx) => {
      const edges: Array<{ node: { legacyResourceId: string; createdAt: string } }> =
        json.data?.[alias(idx)]?.edges ?? []
      if (!edges.length) {
        result.set(id, null)
        return
      }
      const earliest = edges.reduce((e, cur) =>
        Date.parse(cur.node.createdAt) < Date.parse(e.node.createdAt) ? cur : e
      )
      result.set(id, parseInt(earliest.node.legacyResourceId, 10))
    })
  }

  return result
}

export async function getShopifyMetrics(
  startDate: string,
  endDate: string
): Promise<ShopifyMetrics> {
  const token = process.env.SHOPIFY_ADMIN_TOKEN
  const store = process.env.SHOPIFY_STORE

  if (!token) throw new Error('Shopify not connected — visit /setup to connect')
  if (!store) throw new Error('SHOPIFY_STORE env var not set')

  // Convert Singapore date boundaries to UTC for the Shopify query.
  // Shopify returns created_at in the store's local timezone (SGT, UTC+8),
  // so we must query in UTC to avoid fetching orders from adjacent SGT days.
  // Using new Date(...+08:00).toISOString() avoids the + sign in the URL
  // (which some servers decode as a space, breaking the timezone offset).
  const startUTC = new Date(startDate + 'T00:00:00+08:00').toISOString().slice(0, 19) + 'Z'
  const endUTC   = new Date(endDate   + 'T23:59:59+08:00').toISOString().slice(0, 19) + 'Z'

  const orders: RawOrder[] = []
  let nextUrl: string | null =
    `https://${store}/admin/api/2024-01/orders.json` +
    `?status=any&created_at_min=${startUTC}&created_at_max=${endUTC}` +
    `&fields=id,total_price,created_at,customer&limit=250`

  while (nextUrl) {
    const res: Response = await shopifyFetch(nextUrl, token)
    if (!res.ok) {
      const body = await res.text()
      throw new Error(`Shopify API ${res.status}: ${body}`)
    }
    const json = await res.json()
    orders.push(...json.orders)
    const link: string | null = res.headers.get('Link')
    const next: RegExpMatchArray | null = link?.match(/<([^>]+)>;\s*rel="next"/) ?? null
    nextUrl = next ? next[1] : null
  }

  // Decide which customers need an earliest-order lookup. We only skip the
  // lookup when orders_count is *exactly* 1 (provably a single-order customer,
  // so this order is their first). Any other value — including a missing count —
  // gets the lookup, so we never mislabel a returning order as new by default.
  const needLookup = new Set<number>()
  for (const o of orders) {
    if (o.customer && o.customer.orders_count !== 1) {
      needLookup.add(o.customer.id)
    }
  }
  const lookupIds = [...needLookup]
  const earliestOrderId = await fetchEarliestOrderIdsBatch(lookupIds, store, token)

  const map = new Map<string, ShopifyDay>()
  for (const o of orders) {
    const date = o.created_at.slice(0, 10) // SGT date (Shopify returns in store's local timezone)
    if (date < startDate || date > endDate) continue // safety: skip any out-of-range dates
    const price = parseFloat(o.total_price)

    // Guest orders (no customer) count as new. Single-order customers are new.
    // Otherwise it's new only if this order is that customer's lifetime-earliest.
    let isNew: boolean
    if (!o.customer) {
      isNew = true
    } else if (o.customer.orders_count === 1) {
      isNew = true
    } else {
      const earliest = earliestOrderId.get(o.customer.id)
      isNew = earliest == null ? true : earliest === o.id
    }

    const prev =
      map.get(date) ??
      {
        date, revenue: 0, newRevenue: 0, repeatRevenue: 0,
        orders: 0, newOrders: 0, repeatOrders: 0,
        newPurchases: [], repeatPurchases: [],
      }
    prev.revenue += price
    prev.orders += 1
    const purchase: Purchase = { name: purchaserName(o.customer), amount: parseFloat(price.toFixed(2)) }
    if (isNew) {
      prev.newRevenue += price
      prev.newOrders += 1
      prev.newPurchases.push(purchase)
    } else {
      prev.repeatRevenue += price
      prev.repeatOrders += 1
      prev.repeatPurchases.push(purchase)
    }
    map.set(date, prev)
  }

  const daily = Array.from(map.values())
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((d) => ({
      ...d,
      revenue: parseFloat(d.revenue.toFixed(2)),
      newRevenue: parseFloat(d.newRevenue.toFixed(2)),
      repeatRevenue: parseFloat(d.repeatRevenue.toFixed(2)),
    }))

  const sum = (pick: (d: ShopifyDay) => number) =>
    parseFloat(daily.reduce((s, d) => s + pick(d), 0).toFixed(2))

  return {
    total_revenue: sum((d) => d.revenue),
    total_new_revenue: sum((d) => d.newRevenue),
    total_repeat_revenue: sum((d) => d.repeatRevenue),
    total_orders: daily.reduce((s, d) => s + d.orders, 0),
    total_new_orders: daily.reduce((s, d) => s + d.newOrders, 0),
    total_repeat_orders: daily.reduce((s, d) => s + d.repeatOrders, 0),
    daily,
  }
}
