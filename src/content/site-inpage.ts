import { siteConfigMessageSource, sitePruneMessageSource } from '../shared/constants'
import { siteAdCategory } from '../shared/site-ads'
import { createPruneBridge } from './inpage-bridge'
import type { PruneBridge } from './inpage-bridge'

const category = siteAdCategory(location.hostname)
if (category === 'media') installPlayerPruner(createPruneBridge(siteConfigMessageSource, sitePruneMessageSource))
else if (category === 'image') installSponsorFilter()

function installPlayerPruner(bridge: PruneBridge): void {
  const parse = JSON.parse
  const adFields = ['vast', 'prerolls'] as const

  JSON.parse = function (text, reviver) {
    const parsed: unknown = parse(text, reviver)
    if (!bridge.isEnabled() || !parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return parsed

    // These player fields describe the same pre-roll placement. Preserve the
    // shape expected by the player and leave the stream and subtitles intact.
    let removed = false
    for (const key of adFields) {
      const field = Object.getOwnPropertyDescriptor(parsed, key)
      if (!field?.writable || !field.value || (Array.isArray(field.value) && !field.value.length)) continue
      if (field.value === '0') continue
      Object.defineProperty(parsed, key, { value: 0 })
      removed = true
    }
    if (removed) bridge.report(1)
    return parsed
  }
}

function installSponsorFilter(): void {
  const selector = [
    'a[href^="https://shockvpn.com/"]',
    'a[aria-label^="Learn more about ShockVPN"]',
    'button[aria-label^="Learn more about ShockVPN"]',
  ].join(',')
  let root: ShadowRoot | undefined
  let hidden: HTMLElement | undefined
  let priorDisplay = ''
  let priorPriority = ''
  let reported = false
  const bridge = createPruneBridge(siteConfigMessageSource, sitePruneMessageSource, false, reconcile)
  const observer = new MutationObserver(reconcile)
  const attachShadow = Element.prototype.attachShadow

  Element.prototype.attachShadow = function (init) {
    const attached = attachShadow.call(this, init)
    if (this.matches('.notice_stack')) {
      root = attached
      observer.disconnect()
      observer.observe(root, { childList: true, subtree: true, characterData: true })
    }
    return attached
  }

  observer.observe(document, { childList: true, subtree: true })

  function reconcile(): void {
    if (!bridge.isEnabled()) {
      if (hidden) hidden.style.setProperty('display', priorDisplay, priorPriority)
      hidden = undefined
      return
    }

    // In the closed-shadow variant, every cell has the same button label.
    // Only the sponsor cell carries the creative as a background image.
    const sponsorCell = root && Array.from(root.querySelectorAll<HTMLElement>('div:has(> button)')).find(cell =>
      cell.querySelector('button')?.textContent?.trim() === 'Learn more about ShockVPN'
      && getComputedStyle(cell).backgroundImage.startsWith('url('),
    )
    const placement = sponsorCell ?? root?.querySelector<HTMLElement>(selector)
      ?? document.querySelector<HTMLElement>(`.notice_stack > :is(${selector}), .hero_extra > :is(${selector})`)
    if (!placement || placement === hidden) return

    hidden = placement
    priorDisplay = placement.style.getPropertyValue('display')
    priorPriority = placement.style.getPropertyPriority('display')
    placement.style.setProperty('display', 'none', 'important')
    if (!reported) {
      reported = true
      bridge.report(1)
    }
  }
}
