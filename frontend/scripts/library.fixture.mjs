// Shared by the browser assertions and optional screenshots. Accounts deliberately reuse folder IDs.
const folderNames = ['城市观察', '设计与技术', '自然笔记', '书桌旁的长篇报道与跨学科田野记录', '待整理'];
const folders = folderNames.map((name, i) => ({ id: `g${i}`, name }));
const subscriptions = [
  ['街角周刊', '步行地图', '巷口电台', '河岸来信', '公共空间札记', '城市声音档案'],
  ['纸面研究所', '开源手记', '中文排印与无障碍交互设计观察通讯'], ['林间通信'],
  ['远行编辑部', '手绘田野志'], [], ['午后书简', '独立刊物观察'],
];
const feeds = subscriptions.flatMap((names, i) => names.map((title, j) => ({ id: `f${i}-${j}`, title, folderId: folders[i]?.id ?? null })));
const subjects = ['当一条旧河道重新穿过街区，沿岸居民怎样为散步、停留和雨天的公共生活留出空间', '雨后的步行地图',
  '从铅字到屏幕：一个小型编辑部重排中文长文章时遇到的行间距与标点问题', '旧书修补师的一天', '候鸟停靠之前，湿地里的声音已经换了一个季节',
  '为第一次来到街区的人设计一张地图，需要删掉哪些信息，又该保留什么', '一张折叠椅的去向', '走进夜间开放的图书室，听志愿者讲述灯光、借阅台和最后一班公交车之间的故事'];
const chapters = ['沿着水线', '在树荫下停留', '从桥的另一端看', '下一次踏查', '回到街角', '画完最后一笔'];
const paragraphs = ['清晨的第一班渡船靠岸时，记录员沿着堤边走了一圈。桥下的石阶还湿着，晨练的人把外套搭在木栏杆上，等茶摊升起第一缕热气。',
  '我们在纸上画下三条不同的步行路线。有人喜欢贴着水边走，有人总在老树下拐弯，还有人只记得路口那家冬天也卖凉茶的小铺。',
  '到了傍晚，原先忙碌的路口慢慢安静下来。从坡道向河面望去，可以同时看到骑车回家的人、收起画架的学生和正在等船的家人。'];
const content = chapters.map(h => `<h2>${h}</h2>${paragraphs.map(p => `<p>${p}</p>`).join('')}`).join('');
const feedOrder = [0, 1, 6, 9, 10, 3, 7, 12, 4, 8, 5, 2, 11, 13];
export const [city, design] = folderNames, [cityFeed] = subscriptions[0], [designFeed] = subscriptions[1];
export const [title, second] = subjects, other = `★ ${subjects[2]}`, [body] = paragraphs;
export const articles = Array.from({ length: 48 }, (_, i) => ({ id: `a${i + 1}`, feedId: feeds[feedOrder[i % feedOrder.length]].id,
  title: subjects[i % 8] + (i >= 8 ? ` · ${chapters[Math.floor(i / 8) - 1]}` : ''),
  isRead: i % 4 === 1, isStarred: i % 7 === 2, isReadLater: i % 5 === 3 }));

export async function installFixture(context, origin) {
  let account = 'reader-a';
  const accounts = new Map(), calls = [];
  await context.route(`${origin}/api/**`, async route => {
    const request = route.request(), method = request.method();
    const { pathname, searchParams: q } = new URL(request.url());
    const path = pathname.slice('/api/'.length);
    const reply = json => route.fulfill({ json });
    calls.push(`${method} ${pathname}`);
    if (path === 'auth/get-session') return reply(account && { user: { id: account } });
    if (method === 'POST' && path === 'auth/sign-out') { account = null; return reply({ success: true }); }
    if (!account && method === 'POST' && path === 'auth/sign-in/email' && request.postDataJSON().email === 'reader-b@example.test') {
      account = 'reader-b'; return reply({ user: { id: account } });
    }
    if (!account) return route.fulfill({ status: 401, json: {} });
    if (!accounts.has(account)) accounts.set(account, structuredClone(articles));
    const rows = accounts.get(account);
    let data;
    if (method === 'GET' && path === 'feeds') data = feeds;
    else if (method === 'GET' && path === 'folders') data = folders;
    else if (method === 'GET' && path === 'smart-folders') data = [{ id: 'week', name: '周末慢读', rules: '{}' }];
    else if (method === 'GET' && ['articles', 'articles/search'].includes(path)) {
      const filtered = rows.filter(row => (!q.has('folderId') || feeds.some(f => f.id === row.feedId && f.folderId === q.get('folderId'))) &&
        (!q.has('feedId') || row.feedId === q.get('feedId')) && (!q.has('filter') || (q.get('filter') === 'starred' && row.isStarred)) &&
        row.title.includes(q.get('q') || ''));
      const start = (Number(q.get('page') || 1) - 1) * 30;
      data = { articles: filtered.slice(start, start + 30), total: filtered.length };
    } else if (method === 'GET' && path.startsWith('annotations/article/')) data = [];
    else {
      const [, id, action] = path.split('/');
      const row = path.startsWith('articles/') && rows.find(r => r.id === id);
      if (row && method === 'GET' && !action) row.isRead = true;
      else if (row && method === 'PUT' && action === 'progress') row.readingProgress = request.postDataJSON().progress;
      else if (row && method === 'PUT' && !action && typeof request.postDataJSON().isStarred === 'boolean') row.isStarred = request.postDataJSON().isStarred;
      else return route.fulfill({ status: 404, json: { error: `Unexpected ${method} ${path}` } });
      data = { ...row, userId: account, content, url: `${origin}/sample/${id}` };
    }
    return reply({ success: true, data });
  });
  return calls;
}
