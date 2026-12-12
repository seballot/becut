import { createSign } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const DRIVE = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';

// Full drive scope is required because a plain `drive.file` grant cannot see a
// document that was merely shared with the service account address.
const SCOPE = 'https://www.googleapis.com/auth/drive';

function base64url(input) {
  return Buffer.from(input).toString('base64url');
}

/**
 * Signed JWT (RS256) for the service account, exchanged for an access token.
 * Avoids pulling googleapis/google-auth-library for ~40 lines of crypto.
 */
async function accessToken(credentialsPath) {
  const raw = await readFile(credentialsPath, 'utf8');
  const sa = JSON.parse(raw);

  const now = Math.floor(Date.now() / 1000);
  const header = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = base64url(
    JSON.stringify({
      iss: sa.client_email,
      scope: SCOPE,
      aud: TOKEN_URL,
      iat: now,
      exp: now + 3600,
    }),
  );

  const signer = createSign('RSA-SHA256');
  signer.update(`${header}.${claim}`);
  const jwt = `${header}.${claim}.${signer.sign(sa.private_key, 'base64url')}`;

  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: jwt,
    }),
  });

  if (!res.ok) {
    throw new Error(`Auth Google refusée (${res.status}): ${await res.text()}`);
  }
  const { access_token: token } = await res.json();
  return token;
}

export class Drive {
  constructor(token) {
    this.token = token;
  }

  static async fromServiceAccount(credentialsPath) {
    return new Drive(await accessToken(credentialsPath));
  }

  async #request(url, init = {}) {
    const res = await fetch(url, {
      ...init,
      headers: { authorization: `Bearer ${this.token}`, ...init.headers },
    });
    if (!res.ok) {
      throw new Error(`Drive ${init.method ?? 'GET'} ${url} -> ${res.status}: ${await res.text()}`);
    }
    return res;
  }

  /** Raw bytes of a file. */
  async download(fileId) {
    const res = await this.#request(`${DRIVE}/files/${fileId}?alt=media`);
    return Buffer.from(await res.arrayBuffer());
  }

  /** Replace the whole content of a non-Google file (markdown included). */
  async updateContent(fileId, text) {
    await this.#request(`${UPLOAD}/files/${fileId}?uploadType=media`, {
      method: 'PATCH',
      headers: { 'content-type': 'text/markdown; charset=utf-8' },
      body: text,
    });
  }

  /** Create a file, returns its id. */
  async upload({ name, parentId, buffer, mimeType }) {
    const boundary = `becut${Date.now()}`;
    const meta = JSON.stringify({ name, parents: parentId ? [parentId] : undefined });
    const body = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n`),
      Buffer.from(`--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`),
      buffer,
      Buffer.from(`\r\n--${boundary}--`),
    ]);
    const res = await this.#request(`${UPLOAD}/files?uploadType=multipart`, {
      method: 'POST',
      headers: { 'content-type': `multipart/related; boundary=${boundary}` },
      body,
    });
    const json = await res.json();
    return json.id;
  }

  /** Make a file readable by anyone with the link so lh3 URLs resolve. */
  async makePublic(fileId) {
    await this.#request(`${DRIVE}/files/${fileId}/permissions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ role: 'reader', type: 'anyone' }),
    });
  }

  async ensureFolder(name, parentId) {
    const q = encodeURIComponent(
      `name='${name.replace(/'/g, "\\'")}' and mimeType='application/vnd.google-apps.folder' and trashed=false` +
        (parentId ? ` and '${parentId}' in parents` : ''),
    );
    const res = await this.#request(`${DRIVE}/files?q=${q}&fields=files(id,name)`);
    const { files } = await res.json();
    if (files?.length) return files[0].id;
    const created = await this.#request(`${DRIVE}/files`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name,
        mimeType: 'application/vnd.google-apps.folder',
        parents: parentId ? [parentId] : undefined,
      }),
    });
    return (await created.json()).id;
  }
}

/** Public lh3 URL that the Drive markdown preview renders. */
export function publicImageUrl(fileId, width = 1200) {
  return `https://lh3.googleusercontent.com/d/${fileId}=w${width}`;
}
