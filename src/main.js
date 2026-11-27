import './style.css';
import { toPng } from 'html-to-image';
import JSZip from 'jszip';

const $ = selector => document.querySelector(selector);
let mode = 'url';
let blocks = [];
let articleTitle = '日语文章';
let articleTitleMarkup = '日语文章';
const status = message => { $('#status').textContent = message; };

document.querySelectorAll('.tab').forEach(button => button.addEventListener('click', () => {
  mode = button.dataset.mode;
  document.querySelectorAll('.tab').forEach(tab => tab.classList.toggle('active', tab === button));
  $('#urlBox').classList.toggle('hidden', mode !== 'url');
  $('#textBox').classList.toggle('hidden', mode !== 'text');
}));

async function postJson(path, body) {
  const response = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || '请求失败。');
  return data;
}
function textBlocks(text) {
  return text.replace(/\r/g, '').split(/\n\s*\n+/).map(part => part.trim()).filter(Boolean).map(text => ({ type: 'paragraph', text }));
}
async function showArticle(title, nextBlocks) {
  if (!nextBlocks.length) throw new Error('没有找到正文内容。');
  status('正在为文章标注假名…');
  const cleanTitle = markedTitleSource(title || '日语文章');
  const marked = await postJson('/api/furigana', { blocks: [{ type: 'title', text: cleanTitle }, ...nextBlocks] });
  articleTitle = title || '日语文章';
  articleTitleMarkup = marked.blocks[0].html;
  blocks = marked.blocks.slice(1);
  $('#readerTitle').innerHTML = articleTitleMarkup;
  $('#articleBody').replaceChildren(...blocks.map(block => {
    const element = document.createElement(block.type === 'heading' ? 'h4' : 'p');
    element.innerHTML = block.html;
    return element;
  }));
  $('#articleMeta').textContent = `${blocks.length} 段 · 可连续滚动阅读`;
  $('#result').classList.remove('hidden');
  status('文章已载入。');
  $('#result').scrollIntoView({ behavior: 'smooth', block: 'start' });
}
function markedTitleSource(title) { return title.replace(/\s*\|\s*文春オンライン.*$/i, '').trim(); }
async function loadFromUrl() {
  const url = $('#url').value.trim();
  if (!/^https?:\/\//i.test(url)) { status('请输入以 http:// 或 https:// 开头的链接。'); return; }
  try {
    status('正在读取并整理网页正文…');
    const article = await postJson('/api/article', { url });
    await showArticle(article.title, article.blocks);
  } catch (error) { status(error.message); }
}
async function loadPastedText() {
  try { await showArticle('日语文章', textBlocks($('#sourceText').value)); }
  catch (error) { status(error.message); }
}
$('#loadUrl').addEventListener('click', loadFromUrl);
$('#makeReader').addEventListener('click', loadPastedText);
$('#url').addEventListener('keydown', event => { if (event.key === 'Enter') loadFromUrl(); });

function createImagePage() {
  const page = document.createElement('section');
  page.className = 'image-page';
  page.innerHTML = `<h3>${articleTitleMarkup}</h3><div class="page-text"></div><footer></footer>`;
  return page;
}
function paginateImages() {
  const pages = [];
  const stage = $('#captureStage');
  let current = createImagePage();
  stage.replaceChildren(current);
  const content = () => current.querySelector('.page-text');
  for (const block of blocks) {
    const node = document.createElement(block.type === 'heading' ? 'h4' : 'p');
    node.innerHTML = block.html;
    content().append(node);
    if (content().scrollHeight > content().clientHeight && content().children.length > 1) {
      content().removeChild(node);
      pages.push(current);
      current.querySelector('footer').textContent = String(pages.length).padStart(3, '0');
      current = createImagePage();
      stage.append(current);
      current.querySelector('.page-text').append(node);
    }
  }
  pages.push(current);
  current.querySelector('footer').textContent = String(pages.length).padStart(3, '0');
  return pages;
}
$('#saveImages').addEventListener('click', async () => {
  const button = $('#saveImages'); button.disabled = true;
  try {
    await document.fonts.ready;
    const pages = paginateImages();
    const zip = new JSZip();
    for (let i = 0; i < pages.length; i++) {
      status(`正在制作横屏图片 ${i + 1}/${pages.length}…`);
      const dataUrl = await toPng(pages[i], { pixelRatio: 1, backgroundColor: '#fffdf8', width: 1600, height: 900 });
      zip.file(`${String(i + 1).padStart(3, '0')}.png`, dataUrl.split(',')[1], { base64: true });
    }
    const blob = await zip.generateAsync({ type: 'blob' });
    const link = document.createElement('a'); link.href = URL.createObjectURL(blob); link.download = 'article-images.zip'; link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 2000);
    status(`已下载 ${pages.length} 张横屏图片。`);
  } catch (error) { status(`图片生成失败：${error.message}`); }
  finally { button.disabled = false; }
});
$('#savePdf').addEventListener('click', () => { status('请在打印窗口中选择「另存为 PDF」。'); window.print(); });
