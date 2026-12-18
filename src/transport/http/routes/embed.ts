import { handleEmbedRequest } from '../../../host/embed-route.ts'
import type { HttpRequestLike, HttpResponseLike } from '../../../host/media-route.ts'
import type { RouteRegistrar } from '../respond.ts'
import { collectWorkspaceRoots, type PreviewServices } from './media.ts'

export function register(reg: RouteRegistrar, services: PreviewServices): void {
  reg({
    kind: 'exact',
    path: '/plugins/agy-link/embed',
    handler: (req, res) => {
      const conn = services.connection?.()
      handleEmbedRequest(req as HttpRequestLike, res as HttpResponseLike, {
        workspaceRoots: collectWorkspaceRoots(services, { includeDownloadsAndTmp: false }),
        ...(conn ? { connection: conn } : {}),
      })
    },
  })
}
