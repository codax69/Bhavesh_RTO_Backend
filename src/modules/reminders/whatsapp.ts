import { env } from '../../config/env.js';
import { isUuid } from '../../utils/uuid.js';

export interface WhatsAppProvider {
  sendMessage(toNumber: string, message: string): Promise<Record<string, unknown>>;
  uploadMedia(fileBytes: Buffer, filename: string, mimeType: string): Promise<string>;
  sendDocument(
    toNumber: string,
    mediaId: string,
    caption: string,
    filename: string,
  ): Promise<Record<string, unknown>>;
}

export class StubWhatsAppProvider implements WhatsAppProvider {
  async sendMessage(toNumber: string, message: string) {
    console.log(`\n📱  [WhatsApp STUB] To ${toNumber}:\n${message}\n`);
    return { provider: 'stub', detail: 'Stub mode — logged to console, no real message sent.' };
  }

  async uploadMedia(fileBytes: Buffer, filename: string, mimeType: string) {
    console.log(`\n📱  [WhatsApp STUB] Uploaded media: ${filename} (${mimeType}, ${fileBytes.length} bytes)`);
    return 'stub-media-id-000';
  }

  async sendDocument(toNumber: string, _mediaId: string, caption: string, filename: string) {
    console.log(`\n📱  [WhatsApp STUB] To ${toNumber}: document '${filename}' caption='${caption}'`);
    return {
      provider: 'stub',
      detail: 'Stub mode — document logged to console, no real message sent.',
    };
  }
}

async function parseJson(response: Response): Promise<Record<string, unknown>> {
  const text = await response.text();
  if (!text) return {};
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return { raw: text };
  }
}

async function assertOk(response: Response, prefix: string): Promise<Record<string, unknown>> {
  const body = await parseJson(response);
  if (!response.ok) {
    throw new Error(`${prefix} HTTP ${response.status}: ${JSON.stringify(body)}`);
  }
  return body;
}

export class MetaCloudAPIProvider implements WhatsAppProvider {
  constructor(
    private readonly token: string,
    private readonly phoneNumberId: string,
  ) {}

  private cleanPhone(phone: string): string {
    const trimmed = String(phone).trim();
    const hasPlus = trimmed.startsWith('+');
    const hasDoubleZero = trimmed.startsWith('00');
    const hasInternationalPrefix = hasPlus || hasDoubleZero;
    let digits = trimmed.replace(/[\s-]/g, '').replace(/^\+/, '');
    if (hasDoubleZero) digits = digits.replace(/^00/, '');
    if (!hasInternationalPrefix && /^\d{10}$/.test(digits)) digits = `91${digits}`;
    return digits;
  }

  async sendMessage(toNumber: string, message: string) {
    const response = await fetch(`https://graph.facebook.com/v19.0/${this.phoneNumberId}/messages`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to: this.cleanPhone(toNumber),
        type: 'text',
        text: { body: message },
      }),
      signal: AbortSignal.timeout(10_000),
    });
    return assertOk(response, 'Meta Cloud API');
  }

  async uploadMedia(fileBytes: Buffer, filename: string, mimeType: string) {
    const form = new FormData();
    form.append('messaging_product', 'whatsapp');
    form.append('type', mimeType);
    form.append('file', new Blob([fileBytes], { type: mimeType }), filename);

    const response = await fetch(`https://graph.facebook.com/v19.0/${this.phoneNumberId}/media`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.token}` },
      body: form,
      signal: AbortSignal.timeout(30_000),
    });
    const body = await assertOk(response, 'Meta media upload');
    return String(body.id);
  }

  async sendDocument(toNumber: string, mediaId: string, caption: string, filename: string) {
    const response = await fetch(`https://graph.facebook.com/v19.0/${this.phoneNumberId}/messages`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to: this.cleanPhone(toNumber),
        type: 'document',
        document: { id: mediaId, caption, filename },
      }),
      signal: AbortSignal.timeout(15_000),
    });
    return assertOk(response, 'Meta document send');
  }
}

export class OpenWAProvider implements WhatsAppProvider {
  private cachedSessionUuid: string | null = null;

  constructor(
    private readonly serverUrl: string,
    private readonly sessionId = 'default',
    private readonly apiKey = '',
  ) {
    this.serverUrl = serverUrl.replace(/\/+$/, '');
  }

  private headers(): Record<string, string> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (this.apiKey) headers['X-API-Key'] = this.apiKey;
    return headers;
  }

  private cleanPhone(phone: string): string {
    const trimmed = String(phone).trim();
    const hasPlus = trimmed.startsWith('+');
    const hasDoubleZero = trimmed.startsWith('00');
    const hasInternationalPrefix = hasPlus || hasDoubleZero;
    let digits = trimmed.replace(/\D/g, '');
    if (hasDoubleZero) digits = digits.slice(2);
    if (!hasInternationalPrefix && digits.length === 10) digits = `91${digits}`;
    return `${digits}@c.us`;
  }

  private async resolveSessionId(): Promise<string> {
    if (this.cachedSessionUuid) return this.cachedSessionUuid;
    if (isUuid(this.sessionId)) {
      this.cachedSessionUuid = this.sessionId;
      return this.sessionId;
    }

    try {
      const byName = await fetch(
        `${this.serverUrl}/api/sessions?name=${encodeURIComponent(this.sessionId)}`,
        { headers: this.headers(), signal: AbortSignal.timeout(5_000) },
      );
      if (byName.ok) {
        const sessions = (await byName.json()) as Array<Record<string, unknown>>;
        const match = sessions.find((session) => session.name === this.sessionId && session.id);
        if (match) {
          this.cachedSessionUuid = String(match.id);
          return this.cachedSessionUuid;
        }
      }

      const all = await fetch(`${this.serverUrl}/api/sessions`, {
        headers: this.headers(),
        signal: AbortSignal.timeout(5_000),
      });
      if (all.ok) {
        const sessions = (await all.json()) as Array<Record<string, unknown>>;
        const match = sessions.find((session) => session.name === this.sessionId && session.id);
        if (match) {
          this.cachedSessionUuid = String(match.id);
          return this.cachedSessionUuid;
        }
      }

      const created = await fetch(`${this.serverUrl}/api/sessions`, {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify({ name: this.sessionId }),
        signal: AbortSignal.timeout(5_000),
      });
      if (created.ok) {
        const data = (await created.json()) as Record<string, unknown>;
        if (data.id) {
          this.cachedSessionUuid = String(data.id);
          return this.cachedSessionUuid;
        }
      }
    } catch (error) {
      console.warn('[openwa] session resolution failed:', error);
    }

    throw new Error(
      `Configured OpenWA session '${this.sessionId}' is absent or unavailable.`,
    );
  }

  private async formatError(response: Response): Promise<string> {
    try {
      const data = (await response.json()) as Record<string, unknown>;
      let message = String(data.message || data.error || `HTTP ${response.status}`);
      if (Array.isArray(data.message)) message = data.message.join('; ');
      const lower = message.toLowerCase();
      const connectionKeywords = [
        'not active',
        'not started',
        'qr',
        'session closed',
        'closed',
        'disconnected',
        'evaluation failed',
        'internal server error',
      ];
      if (connectionKeywords.some((keyword) => lower.includes(keyword))) {
        return (
          `WhatsApp is not connected (${message}). Please open ${this.serverUrl}, ` +
          `start session '${this.sessionId}', and scan the QR code.`
        );
      }
      return `OpenWA error: ${message}`;
    } catch {
      return `OpenWA error (HTTP ${response.status}).`;
    }
  }

  async sendMessage(toNumber: string, message: string) {
    const sessionId = await this.resolveSessionId();
    const payload = { chatId: this.cleanPhone(toNumber), text: message };
    const url = `${this.serverUrl}/api/sessions/${sessionId}/messages/send-text`;

    let response = await fetch(url, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15_000),
    });

    if (!response.ok) {
      throw new Error(await this.formatError(response));
    }
    return parseJson(response);
  }

  async uploadMedia(fileBytes: Buffer, filename: string, mimeType: string) {
    console.log(
      `[openwa] upload_media: encoding ${filename} (${mimeType}, ${fileBytes.length} bytes) as base64`,
    );
    return fileBytes.toString('base64');
  }

  private async resolveDocumentSession(): Promise<string> {
    let sessions: Array<Record<string, unknown>>;
    try {
      const response = await fetch(`${this.serverUrl}/api/sessions`, {
        headers: this.headers(),
        signal: AbortSignal.timeout(5_000),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      sessions = (await response.json()) as Array<Record<string, unknown>>;
    } catch (error) {
      throw new Error('Unable to verify a connected OpenWA session for document sending.');
    }

    if (!Array.isArray(sessions)) {
      throw new Error('OpenWA returned an invalid session list for document sending.');
    }

    const isReady = (session: Record<string, unknown>) =>
      session?.engineLoaded === true && String(session?.status || '').toLowerCase() === 'ready';

    const configured = String(this.sessionId);
    const matches = sessions.filter(
      (session) =>
        (String(session.id || '') === configured || String(session.name || '') === configured) &&
        isReady(session),
    );

    let selected = matches.find((session) => String(session.id || '') === configured) || null;
    if (!selected && matches.length === 1) selected = matches[0];

    if (!selected) {
      if (matches.length > 1) {
        throw new Error(
          `Multiple ready OpenWA sessions match '${configured}'; configure OPENWA_SESSION_ID to a unique session UUID.`,
        );
      }
      throw new Error(
        `Configured OpenWA session '${configured}' is absent or not ready for document sending.`,
      );
    }

    const sessionId = String(selected?.id || '');
    if (!sessionId) throw new Error('OpenWA returned a connected session without an ID.');
    return sessionId;
  }

  async sendDocument(toNumber: string, mediaId: string, caption: string, filename: string) {
    const sessionId = await this.resolveDocumentSession();
    const payload = {
      chatId: this.cleanPhone(toNumber),
      base64: mediaId.startsWith('data:') ? mediaId.split(',')[1] : mediaId,
      mimetype: 'application/pdf',
      filename: (filename || 'receipt.pdf').slice(0, 255),
      caption: (caption || '').slice(0, 1024),
    };

    console.log(
      `[openwa] send-document: session=${sessionId} chat=${payload.chatId} ` +
        `filename=${JSON.stringify(payload.filename)} base64_chars=${payload.base64.length}`,
    );

    const response = await fetch(
      `${this.serverUrl}/api/sessions/${sessionId}/messages/send-document`,
      {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(30_000),
      },
    );

    if (!response.ok) {
      throw new Error(await this.formatError(response));
    }
    return parseJson(response);
  }
}

export function getWhatsAppProvider(): WhatsAppProvider {
  const providerType = env.WHATSAPP_PROVIDER.toLowerCase();

  if (providerType === 'openwa') {
    return new OpenWAProvider(env.OPENWA_SERVER_URL, env.OPENWA_SESSION_ID, env.OPENWA_API_KEY);
  }
  if (providerType === 'meta') {
    return new MetaCloudAPIProvider(env.WHATSAPP_API_TOKEN, env.WHATSAPP_PHONE_NUMBER_ID);
  }
  if (providerType === 'stub') {
    return new StubWhatsAppProvider();
  }

  if (env.WHATSAPP_API_TOKEN && env.WHATSAPP_PHONE_NUMBER_ID) {
    return new MetaCloudAPIProvider(env.WHATSAPP_API_TOKEN, env.WHATSAPP_PHONE_NUMBER_ID);
  }
  if (
    env.OPENWA_SERVER_URL &&
    (env.OPENWA_SERVER_URL !== 'http://localhost:2785' || env.OPENWA_API_KEY)
  ) {
    return new OpenWAProvider(env.OPENWA_SERVER_URL, env.OPENWA_SESSION_ID, env.OPENWA_API_KEY);
  }
  return new StubWhatsAppProvider();
}
