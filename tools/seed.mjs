/** 生成内定账号的 seed.sql（与 worker 里 PBKDF2 参数一致） */
import fs from 'node:fs';
import crypto from 'node:crypto';

const EMAIL = 'lishulin187@gmail.com';
const NAME = '林';
const PASSWORD = 'shanxi2027';
const ITER = 100000;

const salt = crypto.randomBytes(16);
const bits = crypto.pbkdf2Sync(PASSWORD, salt, ITER, 32, 'sha256');

const id = crypto.randomUUID();
const now = Date.now();
const sql = `-- 内定账号：${EMAIL} / ${PASSWORD}
INSERT OR IGNORE INTO users (id, email, name, password_hash, salt, created_at)
VALUES ('${id}', '${EMAIL}', '${NAME}', '${bits.toString('base64')}', '${salt.toString('base64')}', ${now});
`;
fs.writeFileSync('D:\\AiSpace\\DSH\\shanxi-trip-web\\seed.sql', sql, 'utf8');
console.log(sql);
