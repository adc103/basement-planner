import { canInpaint, imageModelFor, normalizeAIConfig, type AIConfig } from './config.js';
export type InpaintSurface = 'floor' | 'wall';
const DATA_URL = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/;
/** Send the orthographic context and separate binary mask to the configured provider.
 * A rejected/malformed response is not an instruction to show a broken texture. */
export async function inpaintSurface(
  config: AIConfig,
  contextDataUrl: string,
  maskDataUrl: string,
  surface: InpaintSurface,
  signal?: AbortSignal,
  fetcher: typeof fetch = fetch,
): Promise<Blob | null> {
  signal?.throwIfAborted();
  try {
    const cfg = normalizeAIConfig(config);
    if (
      !canInpaint(cfg) ||
      contextDataUrl.length > 8_000_000 ||
      maskDataUrl.length > 8_000_000 ||
      !DATA_URL.test(contextDataUrl) ||
      !DATA_URL.test(maskDataUrl)
    )
      return null;
    const res = await fetcher(cfg.baseUrl + '/chat/completions', {
      method: 'POST',
      signal,
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      headers: { 'Content-Type': 'application/json', ...(cfg.apiKey ? { Authorization: 'Bearer ' + cfg.apiKey } : {}) },
      body: JSON.stringify({
        model: imageModelFor(cfg),
        modalities: ['image', 'text'],
        stream: false,
        messages: [
          {
            role: 'user',
            content: [
              {
                type: 'text',
                text: `The first image is a wide orthographic architectural scan of the ${surface}. The second image is its binary edit mask: white pixels are the region to reconstruct; black pixels must remain unchanged. Seamlessly continue the surrounding floor, rug pattern, and wall surfaces across the masked region, matching exact color, lighting, shadow direction, and texture grain. Do not place any furniture or objects in the masked area. Preserve framing, orientation, scale and aspect ratio. Return the edited first image, not the mask, without text.`,
              },
              { type: 'image_url', image_url: { url: contextDataUrl } },
              { type: 'image_url', image_url: { url: maskDataUrl } },
            ],
          },
        ],
      }),
    });
    signal?.throwIfAborted();
    if (!res.ok) return null;
    const json = await res.json(),
      message = json?.choices?.[0]?.message,
      url =
        message?.images?.[0]?.image_url?.url ??
        (Array.isArray(message?.content)
          ? message.content.find(
              (p: unknown) => typeof p === 'object' && p !== null && 'type' in p && p.type === 'image_url',
            )?.image_url?.url
          : undefined);
    if (typeof url !== 'string' || url.length > 22_000_000) return null;
    const match = DATA_URL.exec(url);
    if (!match) return null;
    const binary = atob(match[2]),
      bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    signal?.throwIfAborted();
    return bytes.length ? new Blob([bytes], { type: match[1] }) : null;
  } catch (error) {
    if (signal?.aborted) throw signal.reason ?? error;
    return null;
  }
}
