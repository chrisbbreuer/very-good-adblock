import generatedNetworkHosts from './generated/network-hosts.json'
import { hostnameFromUrl, normalizeHostname, siteMatches } from '../shared/domain'
import { isProtectedSearchHost } from '../shared/search-navigation'
import { curatedRuleSeeds, redirectRuleSeeds } from './static-rules'
import { isNavigationHost } from './navigation'
import { hostOfUrlFilter } from './rule-attribution'

/**
 * Lookup set of every host our network rules block, used where rule matches are
 * not directly observable. declarativeNetRequest reports matches only through
 * onRuleMatchedDebug (unpacked installs) and the quota-limited getMatchedRules,
 * so the background falls back to this set when deciding whether a failed
 * request failed because of us (see the webRequest error listener).
 *
 * Hosts are stored as registered domains; a lookup walks parent domains, so a
 * rule for `ads.example.com` also matches `cdn.ads.example.com` — mirroring the
 * `||host^` urlFilter semantics of the rules themselves.
 */
const blockedHosts = new Set<string>()
let refreshedBlockedHosts = new Set<string>()
const hostRuleRequestTypes = new Set([
  'main_frame',
  'script',
  'image',
  'xmlhttprequest',
  'sub_frame',
  'media',
  'font',
  'stylesheet',
])

for (const host of generatedNetworkHosts.hosts) {
  if (host) blockedHosts.add(host)
}

for (const seed of curatedRuleSeeds.filter(seed => !seed.initiatorDomains)) {
  const host = hostOfUrlFilter(seed.urlFilter)
  if (host) blockedHosts.add(host)
}

/** Whether our network rules block this hostname (or one of its parents). */
export function isBlockedHost(hostname: string): boolean {
  let current = normalizeHostname(hostname)
  if (isProtectedSearchHost(current)) return false

  while (current) {
    if (blockedHosts.has(current) || refreshedBlockedHosts.has(current)) return true
    const dot = current.indexOf('.')
    if (dot < 0) return false
    current = current.slice(dot + 1)
  }
  return false
}

/**
 * Whether one of our shipped/refreshed block rules covers this exact request.
 *
 * Chromium reports every extension's cancellations as ERR_BLOCKED_BY_CLIENT,
 * so the background cannot credit that error merely because it occurred. This
 * matcher mirrors our host rules and the small set of curated path rules,
 * including their resource-type scopes, before an error enters our stats.
 */
export function isBlockedRequest(url: string, type: string, initiator?: string): boolean {
  let parsed: URL
  try {
    parsed = new URL(url)
  }
  catch {
    return false
  }

  // Mirror the document-only allow rules, including for refreshed host blocks.
  // A cancellation by another extension must not make us close an SMS link.
  if (type === 'main_frame' && isNavigationHost(parsed.hostname)) return false

  if (type === 'script' && redirectRuleSeeds.some(seed => matchesUrlFilter(parsed, seed.urlFilter))) return false
  if (hostRuleRequestTypes.has(type) && isBlockedHost(parsed.hostname)) return true

  const initiatorHost = initiator ? hostnameFromUrl(initiator) : ''
  return curatedRuleSeeds.some(seed =>
    seed.resourceTypes.some(resourceType => String(resourceType) === type)
    && (!seed.initiatorDomains || siteMatches(initiatorHost, seed.initiatorDomains))
    && matchesUrlFilter(parsed, seed.urlFilter),
  )
}

function matchesUrlFilter(url: URL, urlFilter: string): boolean {
  if (urlFilter.startsWith('||')) {
    const separator = urlFilter.endsWith('^')
    const end = urlFilter.endsWith('|')
    const value = urlFilter.slice(2, separator || end ? -1 : undefined).toLowerCase()
    const slash = value.indexOf('/')
    const hostname = slash < 0 ? value : value.slice(0, slash)
    const path = slash < 0 ? '' : value.slice(slash)
    const requestHostname = url.hostname.toLowerCase()
    const hostMatches = requestHostname === hostname || requestHostname.endsWith(`.${hostname}`)
    if (!hostMatches || !path) return hostMatches

    const target = `${url.pathname}${url.search}`.toLowerCase()
    if (end) return target === path
    return target.startsWith(path) && (!separator || !target[path.length] || /[^a-z\d_.%-]/.test(target[path.length]))
  }

  if (urlFilter.startsWith('|')) {
    return url.href.toLowerCase().startsWith(urlFilter.slice(1).toLowerCase())
  }

  return false
}

/**
 * Merge extra hosts (e.g. the scheduled filter refresh, which lands as dynamic
 * rules after the shipped set was built) into the lookup.
 */
export function replaceRefreshedBlockedHosts(hosts: readonly string[]): void {
  refreshedBlockedHosts = new Set(hosts.map(normalizeHostname).filter(host => host && !isProtectedSearchHost(host)))
}
