// Текст скрипта для Google Ads → Інструменти → Скрипти. Лише читає звіти кабінету й надсилає підсумки в Kresco.

export const GOOGLE_INGEST_URL = "https://p-3-0.vercel.app/api/ads/google-ingest";

export function googleAdsScript(key: string): string {
  return `// Kresco: щоденні цифри Google Ads. Лише читає звіти, у рекламі нічого не змінює.
// Не показуйте цей текст стороннім: у ньому ключ для надсилання цифр.
var URL = ${JSON.stringify(GOOGLE_INGEST_URL)};
var KEY = ${JSON.stringify(key)};
var DAYS = 14;

function main() {
  var account = AdsApp.currentAccount();
  var zone = account.getTimeZone();
  var now = new Date().getTime();
  var from = Utilities.formatDate(new Date(now - DAYS * 86400000), zone, "yyyy-MM-dd");
  var weekFrom = Utilities.formatDate(new Date(now - 7 * 86400000), zone, "yyyy-MM-dd");
  var to = Utilities.formatDate(new Date(now - 86400000), zone, "yyyy-MM-dd");

  var campaigns = rows(
    "SELECT campaign.id, campaign.name, campaign.status, campaign_budget.amount_micros " +
    "FROM campaign WHERE campaign.status != 'REMOVED'"
  ).map(function (r) {
    return {
      name: r.campaign.name,
      status: r.campaign.status,
      dailyBudget: r.campaignBudget ? money(r.campaignBudget.amountMicros) : null
    };
  });

  var days = rows(
    "SELECT segments.date, campaign.id, campaign.name, ad_group.name, ad_group_ad.ad.id, " +
    "metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.conversions " +
    "FROM ad_group_ad WHERE segments.date BETWEEN '" + from + "' AND '" + to + "'"
  ).map(function (r) {
    return {
      day: r.segments.date,
      campaignId: String(r.campaign.id),
      campaignName: r.campaign.name,
      adId: String(r.adGroupAd.ad.id),
      adName: r.adGroup.name,
      spend: money(r.metrics.costMicros),
      impressions: Number(r.metrics.impressions || 0),
      clicks: Number(r.metrics.clicks || 0),
      conversions: Number(r.metrics.conversions || 0)
    };
  });

  var searchTerms = [];
  try {
    searchTerms = rows(
      "SELECT search_term_view.search_term, metrics.impressions, metrics.clicks, metrics.cost_micros " +
      "FROM search_term_view WHERE segments.date BETWEEN '" + weekFrom + "' AND '" + to + "' " +
      "ORDER BY metrics.impressions DESC LIMIT 30"
    ).map(function (r) {
      return {
        term: r.searchTermView.searchTerm,
        impressions: Number(r.metrics.impressions || 0),
        clicks: Number(r.metrics.clicks || 0),
        spend: money(r.metrics.costMicros)
      };
    });
  } catch (e) {
    Logger.log("Пошукові запити не прочитано: " + e);
  }

  var response = UrlFetchApp.fetch(URL, {
    method: "post",
    contentType: "application/json",
    headers: { "x-kresco-key": KEY },
    payload: JSON.stringify({
      accountId: account.getCustomerId(),
      currency: account.getCurrencyCode(),
      campaigns: campaigns,
      days: days,
      searchTerms: searchTerms
    }),
    muteHttpExceptions: true
  });
  var code = response.getResponseCode();
  Logger.log("Kresco відповів " + code + ": " + response.getContentText().slice(0, 300));
  if (code !== 200) throw new Error("Kresco не прийняв цифри: " + code);
}

function rows(query) {
  var out = [];
  var result = AdsApp.search(query);
  while (result.hasNext()) out.push(result.next());
  return out;
}

function money(micros) {
  return Number(micros || 0) / 1000000;
}
`;
}
