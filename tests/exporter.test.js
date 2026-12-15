import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toCSV, download, CSV_COLUMNS } from '../exporter/csv.js';
import { toBackup } from '../exporter/json.js';
import { resetDB, makeRecord } from './helpers.js';
import { putVideos, saveRules, setMeta, deleteVideos, exportAll, importAll, queryVideos } from '../store/db.js';

test('toCSV: BOM 首字符、固定列顺序、RFC4180 转义、数组分号拼接', () => {
  const rec = makeRecord({
    aweme_id: '7101', desc: '红烧肉, "超级"好吃\n第二行', hashtags: ['美食', '下饭菜'], tags: ['美食'],
    category: '美食', source: 'rule', stats: { digg: 10, comment: 20, collect: 30, share: 40 }, list_order: 3,
    create_time: 1700000000, duration: 30000, media_type: 'video', note: '备注,含逗号', first_seen: 111, status: 'normal'
  });
  const csv = toCSV([rec]);
  assert.equal(csv[0], '\uFEFF');
  const lines = csv.slice(1).split('\r\n');
  assert.equal(lines[0], CSV_COLUMNS.join(','));
  assert.equal(lines[0], 'aweme_id,desc,hashtags,author_name,author_uid,category,tags,create_time,like_order,duration,media_type,share_url,cover_url,stats_digg,stats_comment,stats_collect,stats_share,first_seen,status,note');
  // 行内含换行，因此按记录解析需要识别引号；直接断言关键片段
  assert.ok(csv.includes('"红烧肉, ""超级""好吃\n第二行"'));
  assert.ok(csv.includes('美食;下饭菜'));
  assert.ok(csv.includes('"备注,含逗号"'));
  assert.ok(csv.includes(',10,20,30,40,111,normal,'));
  assert.ok(csv.endsWith('\r\n'));
  assert.equal(toCSV([]), '\uFEFF' + CSV_COLUMNS.join(',') + '\r\n');
  // 简单行解析：普通字段
  const simple = toCSV([makeRecord({ desc: '简单标题', note: '', list_order: 0 })]).slice(1).split('\r\n')[1].split(',');
  assert.equal(simple[1], '简单标题');
  assert.equal(simple[8], '0');
});

test('download: Node 环境无 document 时明确报错而非静默', () => {
  assert.throws(() => download('a.csv', 'x', 'text/csv'), /不支持浏览器下载/);
});

test('toBackup: 剔除 settings.ai.apiKey，schema=1，空参数容错', () => {
  const backup = toBackup(
    [makeRecord({ aweme_id: '7201' })],
    [{ id: 'r1', name: '美食' }],
    [{ aweme_id: '9', deleted_at: 1 }],
    [{ key: 'settings', value: { ai: { apiKey: 'SECRET', model: 'm', enabled: true }, autoSync: true } }]
  );
  assert.equal(backup.schema, 1);
  assert.equal(backup.videos.length, 1);
  assert.equal(backup.rules.length, 1);
  assert.equal(backup.tombstones.length, 1);
  assert.equal(backup.meta[0].value.ai.apiKey, undefined);
  assert.equal(backup.meta[0].value.ai.model, 'm');
  assert.equal(JSON.stringify(backup).includes('SECRET'), false);
  const empty = toBackup();
  assert.deepEqual({ v: empty.videos, r: empty.rules, t: empty.tombstones, m: empty.meta }, { v: [], r: [], t: [], m: [] });
});

test('导出 JSON 再 importAll 回空库：记录数与分类一致（端到端）', async () => {
  await resetDB();
  await putVideos([makeRecord({ aweme_id: '7301', category: '美食', tags: ['美食'], source: 'rule', confidence: 0.6 })]);
  await putVideos([makeRecord({ aweme_id: '7302', category: '旅行', tags: ['旅行'], source: 'rule', confidence: 0.6 })]);
  await saveRules([{ id: 'r_food', name: '美食', color: '#f00', include: ['美食'], enabled: true }]);
  await setMeta('settings', { autoSync: true, ai: { enabled: true, apiKey: 'SECRET', baseUrl: '', model: '' } });
  await deleteVideos(['7302']);
  const backup = await exportAll();
  const jsonText = JSON.stringify(toBackup(backup.videos, backup.rules, backup.tombstones, backup.meta));
  assert.equal(jsonText.includes('SECRET'), false);
  await resetDB();
  const res = await importAll(JSON.parse(jsonText));
  assert.equal(res.ok, true);
  const { total, items } = await queryVideos({});
  assert.equal(total, 1);
  assert.equal(items[0].aweme_id, '7301');
  assert.equal(items[0].category, '美食');
});
