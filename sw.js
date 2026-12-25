/*
 * Service worker do AFROSISTERS (PWA instalável).
 *
 * Estratégia:
 * - Navegação (HTML): network-first. Online, sempre busca a versão nova
 *   do app; offline, entrega o index em cache para o app abrir.
 * - Assets com hash no nome (JS/CSS em /assets/): cache-first, pois o
 *   nome muda a cada build — nunca servem versão velha.
 * - Ícones/manifest: stale-while-revalidate.
 * - Chamadas ao Supabase (*.supabase.co) e qualquer outra origem:
 *   sempre rede, nunca cache (dados da empresa nunca ficam no SW).
 *
 * Para invalidar tudo manualmente, aumente a versão abaixo.
 */
const CACHE_VERSION = 'afrosisters-v2'
const SHELL_CACHE = `${CACHE_VERSION}-shell`
const ASSET_CACHE = `${CACHE_VERSION}-assets`

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL_CACHE)
      // App shell mínimo: a página inicial (relativa ao escopo do SW,
      // ex.: /afrosisters/) para abrir offline depois da 1ª visita.
      await cache.add(new URL('./', self.registration.scope).href)
      await self.skipWaiting()
    })(),
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys()
      await Promise.all(
        keys
          .filter((key) => !key.startsWith(CACHE_VERSION))
          .map((key) => caches.delete(key)),
      )
      await self.clients.claim()
    })(),
  )
})

self.addEventListener('fetch', (event) => {
  const { request } = event
  if (request.method !== 'GET') return

  const url = new URL(request.url)

  // Supabase e qualquer origem externa: sempre rede, sem cache.
  if (url.origin !== self.location.origin) return

  // Navegação: network-first com fallback para o shell em cache.
  if (request.mode === 'navigate') {
    event.respondWith(
      (async () => {
        try {
          const response = await fetch(request)
          const cache = await caches.open(SHELL_CACHE)
          cache.put(new URL('./', self.registration.scope).href, response.clone())
          return response
        } catch {
          const cache = await caches.open(SHELL_CACHE)
          const cached = await cache.match(
            new URL('./', self.registration.scope).href,
          )
          if (cached) return cached
          throw new Error('Offline e sem app em cache.')
        }
      })(),
    )
    return
  }

  // Assets com hash: cache-first (imutáveis por nome).
  if (url.pathname.includes('/assets/')) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(ASSET_CACHE)
        const cached = await cache.match(request)
        if (cached) return cached
        const response = await fetch(request)
        if (response.ok) cache.put(request, response.clone())
        return response
      })(),
    )
    return
  }

  // Demais arquivos do próprio site (ícones, manifest, favicon):
  // stale-while-revalidate.
  event.respondWith(
    (async () => {
      const cache = await caches.open(ASSET_CACHE)
      const cached = await cache.match(request)
      const network = fetch(request)
        .then((response) => {
          if (response.ok) cache.put(request, response.clone())
          return response
        })
        .catch(() => cached)
      return cached || network
    })(),
  )
})

// ---------------------------------------------------------------------
// Web Push: aviso de nova solicitação mesmo com o aplicativo fechado.
// Só funciona depois de ativar a parte do servidor (tabela de
// inscrições + Edge Function + chaves VAPID — ver
// supabase/migration_2026-12-25_push_notificacoes.sql). Sem isso,
// nenhum push chega e o alerta vale com o painel aberto.
// ---------------------------------------------------------------------
self.addEventListener('push', (event) => {
  let data = {}
  try {
    data = event.data ? event.data.json() : {}
  } catch {
    data = { body: event.data ? event.data.text() : '' }
  }
  const title = data.title || '🔔 Nova solicitação — AfroSisters'
  const options = {
    body: data.body || 'Uma cliente solicitou um serviço. Toque para ver na Agenda.',
    icon: new URL('icons/icon-192.png', self.registration.scope).href,
    badge: new URL('icons/icon-192.png', self.registration.scope).href,
    tag: data.tag || 'afrosisters-solicitacao',
    renotify: false,
    vibrate: [200, 100, 200],
    data: {
      url: data.url || new URL('painel/agenda', self.registration.scope).href,
    },
  }
  event.waitUntil(self.registration.showNotification(title, options))
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const url =
    (event.notification.data && event.notification.data.url) ||
    new URL('painel/agenda', self.registration.scope).href
  event.waitUntil(
    (async () => {
      const windows = await clients.matchAll({
        type: 'window',
        includeUncontrolled: true,
      })
      for (const client of windows) {
        if (client.url.startsWith(self.registration.scope) && 'focus' in client) {
          await client.focus()
          if ('navigate' in client) await client.navigate(url).catch(() => {})
          return
        }
      }
      await clients.openWindow(url)
    })(),
  )
})
