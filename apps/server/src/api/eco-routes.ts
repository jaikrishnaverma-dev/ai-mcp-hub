/**
 * Ecosystem SSO & App Launcher routes for MCP Hub.
 *
 * Zero new dependencies (uses Node built-in crypto + header cookie parsing)
 * so esbuild production bundles remain self-contained.
 */
import crypto from 'crypto';
import { Router, type Request, type Response } from 'express';
import { User } from '../modules/auth/model.js';
import { Endpoint } from '../modules/endpoints/model.js';
import { logger } from '../config/index.js';

const ECO_TX_COOKIE = 'mcphub_eco_tx';
const ECO_SESSION_COOKIE = 'mcphub_eco_session';
const ECO_APPS_CACHE_MS = 5 * 60 * 1000;

export interface EcoLauncherApp {
  app_key: string;
  display_name: string;
  description: string;
  logo_url: string | null;
  app_url: string;
  icon_key: string;
}

const DEFAULT_LAUNCHER_APPS: EcoLauncherApp[] = [
  {
    app_key: 'spent',
    display_name: 'Spent App',
    description: 'Expenses, wallets & bill splitting',
    logo_url: 'https://apptiva.in/transparent_logo.png',
    app_url: 'https://apptiva.in',
    icon_key: 'wallet',
  },
  {
    app_key: 'duo',
    display_name: 'Duo',
    description: 'Private two-person chat app',
    logo_url: null,
    app_url: 'https://duo.apptiva.in',
    icon_key: 'chat',
  },
  {
    app_key: 'mcp-hub',
    display_name: 'MCP Hub',
    description: 'Daily brief, tasks & AI MCP tools',
    logo_url: null,
    app_url: 'https://mcphub.apptiva.in/brief',
    icon_key: 'hub',
  },
];

let cachedEcoApps: { at: number; apps: EcoLauncherApp[] } | null = null;

function getSecret(): string {
  // Stable per-process fallback if ECO_SESSION_SECRET isn't configured yet
  if (process.env['ECO_SESSION_SECRET']) return process.env['ECO_SESSION_SECRET'];
  if (process.env['JWT_SECRET']) return process.env['JWT_SECRET'];
  if (!runtimeFallbackSecret) {
    runtimeFallbackSecret = crypto.randomBytes(32).toString('hex');
  }
  return runtimeFallbackSecret;
}
let runtimeFallbackSecret = '';

function getSpentFrontendUrl(): string {
  return (process.env['SPENT_FRONTEND_URL'] || 'https://apptiva.in').replace(/\/$/, '');
}

function getSpentApiBaseUrl(): string {
  if (process.env['SPENT_ECO_API_URL']) {
    return process.env['SPENT_ECO_API_URL'].replace(/\/$/, '');
  }
  const legacy = process.env['SPENT_API_URL'] || 'https://apptiva.in/backend/api/login.php';
  return legacy.replace(/\/login\.php$/i, '').replace(/\/$/, '');
}

function getEcoAppKey(): string {
  return process.env['ECO_APP_KEY'] || 'mcp-hub';
}

function getEcoRedirectUri(): string {
  if (process.env['ECO_REDIRECT_URI']) return process.env['ECO_REDIRECT_URI'];
  const pub = (process.env['PUBLIC_URL'] || 'https://mcphub.apptiva.in').replace(/\/$/, '');
  return `${pub}/api/auth/eco/callback`;
}

function isSecureCookie(): boolean {
  const pub = process.env['PUBLIC_URL'] || '';
  return process.env['NODE_ENV'] === 'production' || pub.startsWith('https://');
}

function parseCookies(header?: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

function serializeCookie(
  name: string,
  value: string,
  opts: { maxAgeSec?: number; httpOnly?: boolean } = {}
): string {
  const parts = [`${name}=${encodeURIComponent(value)}`, 'Path=/', 'SameSite=Lax'];
  if (opts.httpOnly !== false) parts.push('HttpOnly');
  if (isSecureCookie()) parts.push('Secure');
  if (opts.maxAgeSec !== undefined) parts.push(`Max-Age=${opts.maxAgeSec}`);
  return parts.join('; ');
}

function signPayload(payload: object, ttlSec: number): string {
  const body = { ...payload, exp: Math.floor(Date.now() / 1000) + ttlSec };
  const data = Buffer.from(JSON.stringify(body)).toString('base64url');
  const sig = crypto.createHmac('sha256', getSecret()).update(data).digest('base64url');
  return `${data}.${sig}`;
}

function verifyPayload<T>(token: string | undefined): T | null {
  if (!token) return null;
  const dot = token.indexOf('.');
  if (dot <= 0) return null;
  const data = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expected = crypto.createHmac('sha256', getSecret()).update(data).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(data, 'base64url').toString('utf8')) as { exp?: number };
    if (!parsed.exp || parsed.exp < Math.floor(Date.now() / 1000)) return null;
    return parsed as T;
  } catch {
    return null;
  }
}

function sanitizeReturnTo(raw: unknown): string {
  if (typeof raw !== 'string') return '/brief';
  const trimmed = raw.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.includes('\\')) {
    return '/brief';
  }
  return trimmed;
}

function appendQuery(pathOrUrl: string, key: string, value: string): string {
  const sep = pathOrUrl.includes('?') ? '&' : '?';
  return `${pathOrUrl}${sep}${encodeURIComponent(key)}=${encodeURIComponent(value)}`;
}

export const ecoRouter: Router = Router();

// Same-origin proxy for the Apptiva ecosystem app launcher (zero CORS issues)
ecoRouter.get('/eco/apps', async (_req: Request, res: Response) => {
  if (cachedEcoApps && Date.now() - cachedEcoApps.at < ECO_APPS_CACHE_MS) {
    res.json({ success: true, apps: cachedEcoApps.apps });
    return;
  }

  try {
    const appsUrl = `${getSpentApiBaseUrl()}/eco/apps.php`;
    const upstream = await fetch(appsUrl, { signal: AbortSignal.timeout(4000) });
    const data = (await upstream.json()) as { success?: boolean; apps?: EcoLauncherApp[] };
    if (data?.success && Array.isArray(data.apps) && data.apps.length > 0) {
      cachedEcoApps = { at: Date.now(), apps: data.apps };
      res.json({ success: true, apps: data.apps });
      return;
    }
  } catch {
    // Keep fallback apps silently
  }

  res.json({ success: true, apps: cachedEcoApps?.apps || DEFAULT_LAUNCHER_APPS });
});

// Start Eco-Login SSO flow (PKCE S256 + CSRF state)
ecoRouter.get('/auth/eco/start', (req: Request, res: Response) => {
  const state = crypto.randomBytes(24).toString('hex');
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  const returnTo = sanitizeReturnTo(req.query['returnTo']);
  const mode = req.query['mode'] === 'signup' ? 'signup' : '';
  const prompt =
    req.query['prompt'] === 'none' || req.query['prompt'] === 'login'
      ? String(req.query['prompt'])
      : '';

  const txToken = signPayload({ type: 'eco_tx', state, verifier, returnTo }, 600);
  res.append('Set-Cookie', serializeCookie(ECO_TX_COOKIE, txToken, { maxAgeSec: 600 }));

  const loginUrl = new URL(`${getSpentFrontendUrl()}/eco-login`);
  loginUrl.searchParams.set('app', getEcoAppKey());
  loginUrl.searchParams.set('redirect_uri', getEcoRedirectUri());
  loginUrl.searchParams.set('state', state);
  loginUrl.searchParams.set('code_challenge', challenge);
  loginUrl.searchParams.set('code_challenge_method', 'S256');
  if (mode) loginUrl.searchParams.set('mode', mode);
  if (prompt) loginUrl.searchParams.set('prompt', prompt);

  res.redirect(loginUrl.toString());
});

// Handle Eco-Login callback, exchange code server-to-server, upsert shadow User
ecoRouter.get('/auth/eco/callback', async (req: Request, res: Response) => {
  const cookies = parseCookies(req.headers.cookie);
  const tx = verifyPayload<{ type: string; state: string; verifier: string; returnTo: string }>(
    cookies[ECO_TX_COOKIE]
  );

  res.append('Set-Cookie', serializeCookie(ECO_TX_COOKIE, '', { maxAgeSec: 0 }));
  const fallbackReturn = tx?.returnTo || '/brief';

  const oauthError = typeof req.query['error'] === 'string' ? req.query['error'] : '';
  if (oauthError) {
    const msg =
      oauthError === 'access_denied' ? 'Sign in was cancelled.' : 'Please sign in with Spent App.';
    res.redirect(appendQuery(fallbackReturn, 'authError', msg));
    return;
  }

  const code = typeof req.query['code'] === 'string' ? req.query['code'] : '';
  const state = typeof req.query['state'] === 'string' ? req.query['state'] : '';

  if (!tx || tx.type !== 'eco_tx' || !code || !state || state !== tx.state) {
    res.redirect(appendQuery(fallbackReturn, 'authError', 'Sign in session expired. Please try again.'));
    return;
  }

  const exchangeBody: Record<string, string> = {
    app: getEcoAppKey(),
    code,
    redirect_uri: getEcoRedirectUri(),
    code_verifier: tx.verifier,
  };
  if (process.env['ECO_CLIENT_SECRET']) {
    exchangeBody['client_secret'] = process.env['ECO_CLIENT_SECRET'];
  }

  let data: {
    success?: boolean;
    message?: string;
    user?: {
      id?: number | string;
      email?: string;
      full_name?: string;
      firstname?: string;
      lastname?: string;
    };
  };

  try {
    const exchangeUrl = `${getSpentApiBaseUrl()}/eco/exchange.php`;
    const exchangeRes = await fetch(exchangeUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(exchangeBody),
    });
    data = (await exchangeRes.json()) as typeof data;
  } catch (err) {
    logger.error({ err }, 'MCP Hub eco-login exchange failed');
    res.redirect(appendQuery(tx.returnTo, 'authError', 'Could not reach Spent App login server.'));
    return;
  }

  const spentUserIdStr = String(data?.user?.id || '').trim();
  const cleanEmail = String(data?.user?.email || '').trim().toLowerCase();

  if (!data?.success || !spentUserIdStr || !cleanEmail) {
    res.redirect(
      appendQuery(tx.returnTo, 'authError', data?.message || 'Unable to verify Spent App account.')
    );
    return;
  }

  const displayName =
    (data.user?.full_name || '').trim() ||
    `${data.user?.firstname || ''} ${data.user?.lastname || ''}`.trim() ||
    cleanEmail.split('@')[0] ||
    'User';

  let user = await User.findOne({
    $or: [{ externalId: spentUserIdStr }, { email: cleanEmail }],
  });

  if (!user) {
    user = await User.create({
      externalId: spentUserIdStr,
      email: cleanEmail,
      name: displayName,
      timezone: 'Asia/Kolkata',
    });
  } else {
    user.externalId = spentUserIdStr;
    if (displayName) user.name = displayName;
    await user.save();
  }

  const sessionToken = signPayload({ type: 'eco_session', userId: user._id.toString() }, 90 * 86400);
  res.append(
    'Set-Cookie',
    serializeCookie(ECO_SESSION_COOKIE, sessionToken, { maxAgeSec: 90 * 86400 })
  );

  res.redirect(tx.returnTo);
});

// Return active Eco-Login session for portal hydration
ecoRouter.get('/auth/eco/session', async (req: Request, res: Response) => {
  const cookies = parseCookies(req.headers.cookie);
  const sess = verifyPayload<{ type: string; userId: string }>(cookies[ECO_SESSION_COOKIE]);
  if (!sess || sess.type !== 'eco_session' || !sess.userId) {
    res.json({ authenticated: false, user: null });
    return;
  }

  const user = await User.findById(sess.userId);
  if (!user) {
    res.json({ authenticated: false, user: null });
    return;
  }

  res.json({
    authenticated: true,
    user: {
      id: user._id.toString(),
      name: user.name,
      email: user.email,
      timezone: user.timezone,
      externalId: user.externalId,
      createdAt: user.createdAt.toISOString(),
    },
  });
});

ecoRouter.post('/auth/eco/logout', (_req: Request, res: Response) => {
  res.append('Set-Cookie', serializeCookie(ECO_SESSION_COOKIE, '', { maxAgeSec: 0 }));
  res.append('Set-Cookie', serializeCookie(ECO_TX_COOKIE, '', { maxAgeSec: 0 }));
  res.json({ ok: true });
});

// Ecosystem workflow list for Duo AI Assistant (auto-provisions user's default workflows if none exist)
ecoRouter.get('/eco/workflows', async (req: Request, res: Response) => {
  const emailRaw = typeof req.query['email'] === 'string' ? req.query['email'] : '';
  const spentUserIdRaw =
    typeof req.query['spentUserId'] === 'string' ? req.query['spentUserId'].trim() : '';
  const cleanEmail = emailRaw.trim().toLowerCase();

  if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    res.status(400).json({ error: 'Valid email query parameter is required.' });
    return;
  }

  const publicUrl = (process.env['PUBLIC_URL'] || 'https://mcphub.apptiva.in').replace(/\/$/, '');

  try {
    let user = await User.findOne({
      $or: [
        ...(spentUserIdRaw ? [{ externalId: spentUserIdRaw }] : []),
        { email: cleanEmail },
      ],
    });

    if (!user) {
      user = await User.create({
        externalId: spentUserIdRaw || `email:${cleanEmail}`,
        email: cleanEmail,
        name: cleanEmail.split('@')[0] || 'User',
        timezone: 'Asia/Kolkata',
      });
    }

    let endpoints = await Endpoint.find({ ownerId: user._id, status: 'active' })
      .sort({ createdAt: 1 })
      .lean();

    if (endpoints.length === 0) {
      const defaults = [
        {
          ownerId: user._id,
          name: 'Daily Assistant',
          toolAllowlist: [
            'get_daily_brief',
            'create_task',
            'update_task',
            'complete_task',
            'list_tasks',
            'get_task',
            'log_decision',
            'link_tasks',
            'set_blocker',
          ],
          scopes: ['read', 'write'],
          instructions:
            "You are the user's Daily Assistant. Start conversations by calling get_daily_brief when helpful, surface blockers and urgent commitments, and help manage tasks and decisions.",
          status: 'active',
        },
        {
          ownerId: user._id,
          name: 'Project Planner',
          toolAllowlist: [
            'list_tasks',
            'get_task',
            'create_task',
            'update_task',
            'link_tasks',
            'set_blocker',
            'log_decision',
          ],
          scopes: ['read', 'write'],
          instructions:
            'You are the Project Planner. Help break down initiatives, map dependencies with link_tasks, identify bottlenecks, and log architectural decisions.',
          status: 'active',
        },
        {
          ownerId: user._id,
          name: 'Read-Only Observer',
          toolAllowlist: ['get_daily_brief', 'list_tasks', 'get_task'],
          scopes: ['read'],
          instructions:
            'You are a Read-Only Observer. You can inspect tasks and retrieve the daily brief, but cannot make edits or create data.',
          status: 'active',
        },
      ];
      for (const grp of defaults) {
        await Endpoint.create(grp);
      }
      endpoints = await Endpoint.find({ ownerId: user._id, status: 'active' })
        .sort({ createdAt: 1 })
        .lean();
    }

    const workflows = endpoints.map((e) => ({
      id: e._id.toString(),
      name: e.name,
      slug: e.slug,
      mcpUrl: `${publicUrl}/mcp/${e.slug}`,
      toolAllowlist: e.toolAllowlist || [],
      scopes: e.scopes || ['read'],
      instructions: e.instructions ?? null,
      isDefault: e.name.trim().toLowerCase() === 'daily assistant',
      isPublic: false,
    }));

    // Put Daily Assistant first so it's always the natural default
    workflows.sort((a, b) => (a.isDefault === b.isDefault ? 0 : a.isDefault ? -1 : 1));

    res.json({
      success: true,
      workflows,
    });
  } catch (err) {
    logger.error({ err }, 'Failed to fetch eco workflows');
    res.status(500).json({ error: 'Failed to load MCP Hub workflows' });
  }
});
