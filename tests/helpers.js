import 'fake-indexeddb/auto';
import { closeDB } from '../store/db.js';

/** 清空测试数据库（关闭连接后删除，等待 onsuccess）。 */
export async function resetDB() {
  await closeDB();
  await new Promise((resolve) => {
    const req = indexedDB.deleteDatabase('dylikes');
    req.onsuccess = () => resolve();
    req.onerror = () => resolve();
    req.onblocked = () => resolve();
  });
}

/** 构造一条测试用 VideoRecord。 */
export function makeRecord(over = {}) {
  return {
    aweme_id: '1001',
    desc: '红烧肉教程',
    hashtags: ['美食'],
    create_time: 1700000000,
    duration: 30000,
    media_type: 'video',
    author_uid: 'u1',
    author_name: '小王',
    cover_url: '',
    share_url: 'https://www.douyin.com/video/1001',
    stats: { digg: 1, comment: 2, collect: 3, share: 4 },
    ...over
  };
}
