// 秘密の見張り（Issue #20）：公開してはいけないものが、git で管理しているファイルに紛れ込んでいないか
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
const files = execSync('git ls-files', { encoding: 'utf8' }).split('\n').filter(f => f && !/\.(png|jpg|jpeg|webp|ico)$/i.test(f) && f !== 'LICENSE');
const RULES = [
  ['Google のAPIキー', /AIza[0-9A-Za-z_-]{30,}/],
  ['Supabase の秘密キー', /sb_secret_[0-9A-Za-z_-]{10,}/],
  ['OpenAI 等のキー', /\bsk-[A-Za-z0-9]{20,}/],
  ['JWT（ログインの鍵）', /eyJ[A-Za-z0-9_-]{20,}\.eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}/],
  ['Slack のトークン', /xox[abposr]-[0-9A-Za-z-]{10,}/],
  ['Slack の通知先URL', /hooks\.slack\.com\/services\/T[0-9A-Z]+\/B[0-9A-Z]+\/[0-9A-Za-z]+/],
  ['秘密鍵', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  // 個人のアカウント名が入った古い住所（〜.<アカウント名>.workers.dev）。例の example.workers.dev は除く（Issue #21）
  ['個人のアカウント名入りの workers.dev の住所', /[a-z0-9-]+\.(?!example\.)[a-z0-9-]+\.workers\.dev/i]
];
// 名前で見張る：プレフィックスのない秘密（Cloudflare のトークン、合言葉など）が、変数に直接書かれていないか
const NAMED = /\b(ADMIN_TOKEN|ADMIN_PASS\w*|PASSPHRASE|SUPABASE_SECRET_KEY|SUPABASE_SERVICE_ROLE_KEY|GEMINI_API_KEY|GOOGLE_API_KEY|MAPS_API_KEY|CLOUDFLARE_API_TOKEN|CF_API_TOKEN|SLACK_WEBHOOK\w*|SLACK_BOT_TOKEN)\s*[:=]\s*['"`]([^'"`]{8,})['"`]/g;
const NAMED_OK = /^(test-|sb_x|dummy|example|xxx|<|https:\/\/hooks\.slack\.com\/x$)/i;
// 個人のメールアドレス（例として書いたもの・匿名アドレス・会社の連絡先は除く）
const MAIL = /[A-Za-z0-9._%+-]+@(gmail|icloud|me|mac|yahoo|outlook|hotmail|docomo|ezweb|softbank|i\.softbank|au)\.[a-z.]+/gi;
const OK_MAIL = /^(taro|hanako|example|test|you|name|user)[^@]*@/i;
let fails = 0;
for (const f of files) {
  let t;
  try { t = readFileSync(f, 'utf8'); } catch (e) { continue; }
  for (const [name, re] of RULES) if (re.test(t)) { console.log(`NG  ${f}：${name}らしき文字列`); fails++; }
  for (const m of t.matchAll(NAMED)) if (!NAMED_OK.test(m[2])) { console.log(`NG  ${f}：${m[1]} に秘密らしき値が直接書かれています`); fails++; }
  for (const m of t.match(MAIL) || []) if (!OK_MAIL.test(m)) { console.log(`NG  ${f}：個人のメールアドレスらしきもの（${m[0]}…）`); fails++; }
}
// 注意：このテストは今のファイルだけを見る。過去の履歴（コミットの作者メールなど）は公開用リポジトリを履歴なしで作ることで守る（Issue #21）
console.log(fails ? `結果：${fails}件NG` : `OK  ${files.length}ファイルに、秘密らしき文字列・個人のメールアドレスはありません`);
process.exit(fails ? 1 : 0);
