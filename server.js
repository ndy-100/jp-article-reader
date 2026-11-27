import express from 'express';
import { JSDOM } from 'jsdom';
import { Readability } from '@mozilla/readability';
import kuromoji from 'kuromoji';
import path from 'node:path';
import dns from 'node:dns/promises';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const port = Number(process.env.PORT || 3000);
app.use(express.json({ limit: '2mb' }));

const tokenizer = await new Promise((resolve, reject) => {
  const dict = path.join(path.dirname(fileURLToPath(import.meta.resolve('kuromoji'))), '..', 'dict');
  kuromoji.builder({ dicPath: `${dict}${path.sep}` }).build((err, value) => err ? reject(err) : resolve(value));
});

function blockedAddress(address) {
  const version = net.isIP(address);
  if (version === 4) {
    const [a,b] = address.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  if (version === 6) {
    const s = address.toLowerCase();
    return s === '::' || s === '::1' || s.startsWith('fc') || s.startsWith('fd') || s.startsWith('fe8') || s.startsWith('fe9') || s.startsWith('fea') || s.startsWith('feb') || s.startsWith('::ffff:127.') || s.startsWith('::ffff:10.') || s.startsWith('::ffff:192.168.');
  }
  return true;
}
async function validatePublicUrl(input) {
  const url = new URL(input);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('只支持公开网页的 http/https 链接。');
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) throw new Error('不能读取本机或内网地址。');
  const results = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true });
  if (!results.length || results.some(x => blockedAddress(x.address))) throw new Error('目标地址不是公开网页地址。');
  return url;
}
async function fetchPage(input) {
  let target = input;
  for (let redirects = 0; redirects <= 5; redirects++) {
    const url = await validatePublicUrl(target);
    const response = await fetch(url, {
      redirect: 'manual',
      signal: AbortSignal.timeout(18000),
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; KotobaReader/1.0)', 'Accept': 'text/html,application/xhtml+xml' }
    });
    if ([301,302,303,307,308].includes(response.status)) {
      const location = response.headers.get('location');
      if (!location) throw new Error('网页重定向地址缺失。');
      target = new URL(location, url).href;
      continue;
    }
    if (!response.ok) throw new Error(`原网页返回错误（${response.status}）。`);
    const type = response.headers.get('content-type') || '';
    if (!type.includes('html')) throw new Error('链接没有返回 HTML 网页。');
    const html = await response.text();
    if (html.length > 12_000_000) throw new Error('网页内容过大，无法读取。');
    return { html, url: url.href };
  }
  throw new Error('网页重定向次数过多。');
}

function articleBlocks(articleHtml) {
  const dom = new JSDOM(`<main>${articleHtml}</main>`);
  const root = dom.window.document.querySelector('main');
  root.querySelectorAll('script,style,iframe,img,svg,video,audio,figure,form,button').forEach(el => el.remove());
  root.querySelectorAll('a').forEach(a => a.remove());
  const bad = /(^|[-_ ])(ad|ads|advert|banner|promo|related|recommend|social|share|pagination|next|notice|notification)([-_ ]|$)/i;
  root.querySelectorAll('*').forEach(el => {
    if (bad.test(`${el.id} ${el.className}`)) el.remove();
  });
  const blocks = [];
  const walk = element => {
    for (const child of [...element.children]) {
      const tag = child.tagName.toLowerCase();
      if (/^h[1-6]$/.test(tag)) {
        const text = child.textContent.trim();
        if (text) blocks.push({ type: tag === 'h1' ? 'title' : 'heading', text });
      } else if (['p','blockquote','li'].includes(tag)) {
        const text = child.textContent.replace(/\s+/g, ' ').trim();
        if (text && !/^(?:PR|広告|通知|お知らせ|コピー|次のページ|次へ|関連記事|この記事の画像|フォローする|ランキング|著者)/i.test(text) && !/^\d{4}[年/-]\d{1,2}[月/-]\d{1,2}日?$/.test(text) && !/©|撮影[・:]/.test(text)) blocks.push({ type: tag === 'blockquote' ? 'quote' : 'paragraph', text });
      } else if (child.children.length) walk(child);
      else {
        const text = child.textContent.replace(/\s+/g, ' ').trim();
        if (text.length > 45) blocks.push({ type: 'paragraph', text });
      }
    }
  };
  walk(root);
  const title = blocks.find(b => b.type === 'title')?.text || '';
  return { title, blocks: blocks.filter(b => !(b.type === 'title' && b.text === title)) };
}
function escapeHtml(text) {
  return text.replace(/[&<>"']/g, ch => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[ch]);
}
function furigana(text) {
  return tokenizer.tokenize(text).map(token => {
    const surface = token.surface_form || '';
    const reading = token.reading || '';
    const kana = reading && reading !== '*' ? reading.replace(/[\u30a1-\u30f6]/g, c => String.fromCharCode(c.charCodeAt(0) - 0x60)) : '';
    if (/[\u4e00-\u9fff々〆ヵヶ]/.test(surface) && kana && kana !== surface) return `<ruby>${escapeHtml(surface)}<rt>${escapeHtml(kana)}</rt></ruby>`;
    return escapeHtml(surface);
  }).join('');
}
app.post('/api/article', async (req, res) => {
  try {
    const { url } = req.body || {};
    if (typeof url !== 'string' || url.length > 2048) return res.status(400).json({ error: '请输入有效的文章链接。' });
    const page = await fetchPage(url);
    const dom = new JSDOM(page.html, { url: page.url });
    const article = new Readability(dom.window.document, { charThreshold: 200 }).parse();
    if (!article?.content) return res.status(422).json({ error: '没有识别到文章正文。请复制正文后粘贴导入。' });
    const parsed = articleBlocks(article.content);
    const title = article.title?.trim() || parsed.title || '日语文章';
    const blocks = parsed.blocks.length ? parsed.blocks : [{ type: 'paragraph', text: article.textContent }];
    res.json({ title, blocks, source: page.url });
  } catch (error) {
    res.status(400).json({ error: error.message || '读取网页失败。' });
  }
});
app.post('/api/furigana', (req, res) => {
  const blocks = req.body?.blocks;
  if (!Array.isArray(blocks) || blocks.length > 3000) return res.status(400).json({ error: '文章段落格式不正确。' });
  try {
    res.json({ blocks: blocks.map(block => ({ type: block.type, html: furigana(String(block.text || '').slice(0, 10000)) })) });
  } catch { res.status(400).json({ error: '假名标注失败。' }); }
});

app.use(express.static(path.join(here, 'dist')));
app.get('*path', (req, res, next) => {
  if (req.path.startsWith('/api/')) return next();
  res.sendFile(path.join(here, 'dist', 'index.html'), error => error && res.status(404).send('请先运行 npm run build。'));
});
app.listen(port, () => console.log(`Kotoba Reader API: http://localhost:${port}`));
