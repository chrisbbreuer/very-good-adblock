import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'bun:test'
import type { BlockEvent } from '../src/shared/types'
import { buildContentScript, buildEntry } from './helpers/bundle'
import { openChromeView } from './helpers/webview'

it('blocks site-specific ads while preserving the original player and neighboring notices', async () => {
  const [content, main] = await Promise.all([buildContentScript(), buildEntry('src/content/site-inpage.ts')])
  const certDir = await mkdtemp(join(tmpdir(), 'adblock-site-ads-'))
  const keyPath = join(certDir, 'key.pem')
  const certPath = join(certDir, 'cert.pem')
  await Bun.$`openssl req -x509 -newkey rsa:2048 -nodes -keyout ${keyPath} -out ${certPath} -subj /CN=localhost -days 1`.quiet()

  const server = Bun.serve({
    port: 0,
    tls: { key: await Bun.file(keyPath).text(), cert: await Bun.file(certPath).text() },
    fetch(request) {
      const { hostname, search } = new URL(request.url)
      const allowedSites = search ? [hostname] : []
      const page = hostname === 'mentalist-hdrezka.net' ? player : sponsor
      return new Response(`<!doctype html><head>
        <script>
        window.events = [];
        window.chrome = { runtime: { sendMessage: async (message) => {
          if (message.type === 'get-settings') {
            await new Promise(resolve => setTimeout(resolve, 300));
            return { ok: true, data: { settings: { allowedSites: ${JSON.stringify(allowedSites)} } } };
          }
          if (message.type === 'record-blocks') window.events.push(...message.events);
          return { ok: true };
        } } };
        </script>
        <script>${main}</script>
        <script>${content}</script>
        </head><body>${page}</body>`, { headers: { 'content-type': 'text/html; charset=utf-8' } })
    },
  })
  const view = await openChromeView({
    width: 900,
    height: 650,
    backend: {
      type: 'chrome',
      url: false,
      argv: [
        '--host-resolver-rules=MAP mentalist-hdrezka.net 127.0.0.1, MAP adblock.turtlecute.org 127.0.0.1',
        '--proxy-server=direct://',
        '--proxy-bypass-list=*',
        '--ignore-certificate-errors',
        '--allow-insecure-localhost',
        '--disable-features=HttpsUpgrades,HttpsFirstBalancedModeAutoEnable,HttpsFirstModeV2ForEngagedSites',
      ],
    },
  })

  try {
    await view.navigate(`https://mentalist-hdrezka.net:${server.port}/episode`)
    expect(await view.evaluate<unknown>('window.config')).toEqual({ vast: 0, prerolls: 0, stream: 'episode.mp4', subtitles: ['en.vtt'] })
    expect(await view.evaluate<unknown>(`JSON.parse('{"vast":0,"prerolls":[]}')`)).toEqual({ vast: 0, prerolls: [] })
    await waitFor(view, "window.events.some(event => event.source === 'site')")
    expect(await view.evaluate<BlockEvent[]>("window.events.filter(event => event.source === 'site')")).toEqual([
      expect.objectContaining({ count: 1, category: 'media', bytesSaved: 0, videoSecondsSaved: 0 }),
    ])

    await view.navigate(`https://adblock.turtlecute.org:${server.port}/`)
    await waitFor(view, "window.events.some(event => event.source === 'site')")
    expect(await view.evaluate<string[]>('window.displays()')).toEqual(['block', 'none', 'block'])
    expect(await view.evaluate<string>("getComputedStyle(document.querySelector('#bait')).display")).toBe('none')
    await view.evaluate<void>('window.renderSponsor()')
    await view.evaluate<void>("document.querySelector('#late').classList.add('outbrain-ad-slot')")
    await waitFor(view, "window.displays()[1] === 'none'")
    await waitFor(view, "window.events.filter(event => event.cosmetic).length === 2")
    expect(await view.evaluate<BlockEvent[]>("window.events.filter(event => event.source === 'site')")).toEqual([
      expect.objectContaining({ count: 1, category: 'image', bytesSaved: 0 }),
    ])
    expect(await view.evaluate<BlockEvent[]>("window.events.filter(event => event.cosmetic)")).toEqual([
      expect.objectContaining({ count: 1, bytesSaved: 0 }),
      expect.objectContaining({ count: 1, bytesSaved: 0 }),
    ])

    await view.navigate(`https://adblock.turtlecute.org:${server.port}/?allow`)
    await waitFor(view, "getComputedStyle(document.querySelector('#bait')).display !== 'none'")
    expect(await view.evaluate<string[]>('window.displays()')).toEqual(['block', 'block', 'block'])
    expect(await view.evaluate<BlockEvent[]>('window.events')).toEqual([])
  }
  finally {
    view.close()
    server.stop(true)
    await rm(certDir, { recursive: true, force: true })
  }
}, 25_000)

const player = `<script>
  window.config = JSON.parse('{"vast":"https://ads.example/vast.xml","prerolls":["ad.mp4"],"stream":"episode.mp4","subtitles":["en.vtt"]}');
</script>`

const sponsor = `<div class="notice_stack"></div>
  <div id="bait" class="textads"><ins class="adsbygoogle">Ad bait</ins><ins class="adsbygoogle">Creative</ins></div>
  <div id="late">Outbrain slot</div>
  <script>
  const root = document.querySelector('.notice_stack').attachShadow({mode: 'closed'});
  const makeCell = () => '<div><slot></slot><button>Learn more about ShockVPN</button></div>';
  window.renderSponsor = () => {
    root.innerHTML = '<style>div:nth-of-type(2) { background-image: url("data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"); }</style>'
      + makeCell() + makeCell() + makeCell();
  };
  window.displays = () => Array.from(root.querySelectorAll('div'), cell => getComputedStyle(cell).display);
  window.renderSponsor();
  </script>`

async function waitFor(view: Bun.WebView, expression: string): Promise<void> {
  for (let attempt = 0; attempt < 50; attempt++) {
    if (await view.evaluate<boolean>(expression)) return
    await Bun.sleep(100)
  }
  throw new Error(`Timed out waiting for ${expression}`)
}
