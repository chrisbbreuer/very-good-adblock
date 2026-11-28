import { siteMatches } from './domain'

export const turtlecuteHosts: string[] = ['adblock.turtlecute.org']
export const hdrezkaPlayerHosts: string[] = [
  'mentalist-hdrezka.net',
  'glee-hdrezka.net',
  'hdrezka-ted-lasso.net',
  'hdreskaz.top',
  'kinozo.cam',
  'kinovod.pro',
]

export function siteAdCategory(hostname: string): 'media' | 'image' | undefined {
  if (siteMatches(hostname, hdrezkaPlayerHosts)) return 'media'
  if (siteMatches(hostname, turtlecuteHosts)) return 'image'
  return undefined
}
