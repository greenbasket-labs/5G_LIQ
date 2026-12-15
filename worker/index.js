const jsonError = (message, status = 400) => new Response(JSON.stringify({ error: message }), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
});

function validPath(path) {
  return typeof path === 'string' && path.startsWith('/networks') &&
    !path.includes('..') && !path.includes('://') && !path.includes('\\') &&
    !/[\r\n]/.test(path);
}

export default {
  async fetch(request, env) {
    const incoming = new URL(request.url);
    if (request.method !== 'GET' || incoming.pathname !== '/api/provider') {
      return jsonError('Not found', 404);
    }

    const provider = incoming.searchParams.get('provider') || '';
    const path = incoming.searchParams.get('path') || '';
    if (!['dexpaprika', 'geckoterminal'].includes(provider) || !validPath(path)) {
      return jsonError('Invalid provider request');
    }

    const key = provider === 'dexpaprika' ? env.DEXPAPRIKA_API_KEY : env.COINGECKO_API_KEY;
    const attempts = provider === 'dexpaprika'
      ? (key
          ? [{ base: 'https://api.dexpaprika.com', header: 'Authorization' }, { base: 'https://api-pro.dexpaprika.com', header: 'Authorization' }]
          : [{ base: 'https://api.dexpaprika.com' }])
      : (key
          ? [{ base: 'https://api.coingecko.com/api/v3/onchain', header: 'x-cg-demo-api-key' }]
          : [{ base: 'https://api.geckoterminal.com/api/v2' }]);

    for (let i = 0; i < attempts.length; i++) {
      const attempt = attempts[i];
      const headers = { Accept: 'application/json', 'User-Agent': 'SolanaLiquidityDetector/1.0' };
      if (key && attempt.header) headers[attempt.header] = key;
      let upstream;
      try {
        upstream = await fetch(attempt.base + path, { method: 'GET', headers, signal: AbortSignal.timeout(25000) });
      } catch (error) {
        return jsonError('Provider network error: ' + String(error), 502);
      }
      if ((upstream.status === 401 || upstream.status === 403) && i + 1 < attempts.length) continue;
      const body = await upstream.text();
      return new Response(body, {
        status: upstream.status,
        headers: {
          'content-type': upstream.headers.get('content-type') || 'application/json',
          'cache-control': 'no-store',
          'x-provider-authenticated': key ? 'true' : 'false',
          'access-control-allow-origin': incoming.origin,
          'vary': 'Origin',
        },
      });
    }
    return jsonError('Provider request failed', 502);
  },
};
