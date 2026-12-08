const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Step 2 of the flow: a signed form that the browser posts to ECPay at once. */
export function checkoutPage(action: string, fields: Record<string, string>): string {
  const inputs = Object.entries(fields)
    .map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`)
    .join('\n    ');
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>Redirecting to ECPay</title>
<style>body{font:16px system-ui,sans-serif;display:grid;place-items:center;height:100vh;margin:0;color:#333}</style></head>
<body>
  <form id="ecpay" method="post" action="${esc(action)}">
    ${inputs}
    <noscript><button type="submit">Continue to ECPay</button></noscript>
  </form>
  <p>Redirecting to ECPay…</p>
  <script>document.getElementById('ecpay').submit();</script>
</body></html>`;
}
