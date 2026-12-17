/**
 * 家用帳本 - LIFF 身分驗證
 *
 * 前端用 liff.getIDToken() 取得 ID Token 隨每次請求送來,
 * 後端呼叫 LINE 的 verify API 確認是本 LINE Login channel 發出的有效 token,
 * 取得 userId 後再比對「設定」工作表的名單。
 * 驗證結果會快取 10 分鐘,避免每次都打 LINE。
 */

function authenticate_(idToken) {
  if (!idToken) throw apiError_('NO_TOKEN', '缺少登入資訊,請從 LINE 重新開啟頁面');

  const channelId = props_().getProperty('LOGIN_CHANNEL_ID');
  if (!channelId) throw apiError_('NO_CONFIG', '尚未設定 LOGIN_CHANNEL_ID 指令碼屬性');

  const cache = CacheService.getScriptCache();
  const digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, idToken);
  const key = 'idt_' + Utilities.base64EncodeWebSafe(digest);

  let userId = cache.get(key);
  if (!userId) {
    const res = UrlFetchApp.fetch('https://api.line.me/oauth2/v2.1/verify', {
      method: 'post',
      payload: { id_token: idToken, client_id: channelId },
      muteHttpExceptions: true,
    });
    if (res.getResponseCode() !== 200) {
      console.warn('ID token verify failed: ' + res.getContentText());
      throw apiError_('BAD_TOKEN', '登入已過期或無效,請重新開啟頁面');
    }
    userId = JSON.parse(res.getContentText()).sub;
    cache.put(key, userId, 600);
  }

  return { userId: userId, user: getUser_(userId) };
}
