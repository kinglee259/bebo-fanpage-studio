'use strict';
// Auto-Topic Brain: learns the Fanpage's winning theme automatically from Revenue ($) -> Engagement -> Win Inbox (zero manual input!)

const STOP_WORDS = new Set([
  'the','and','for','that','this','with','you','your','are','was','were','have','has','had','not','but','what','all','can','her','his','she','they','them','their','from','about','into','just','like','more','out','when','who','how','why','one','two','only','would','could','should','still','even','really','never','always','ever','back','remember','used','feel','feels','looks','look','make','makes','made','getting','going','every','someone','anyone','people','thing','things','time','times','day','days','year','years','good','best','ever','much','many','very','some','here','there','where','which','while','than','then','been','being','will','dont','cant','didnt','doesnt','isnt','arent','thats','youre','theyre','its','im','ive','weve'
]);

function extractTokens(text) {
  const words = String(text || '').toLowerCase().replace(/#[a-z0-9_]+/g, ' ').match(/[a-z0-9]{3,}/g) || [];
  return words.filter((w) => !STOP_WORDS.has(w) && !/^\d{5,}$/.test(w));
}

function learnTopicDna(jobs = [], inbox = []) {
  const published = jobs.filter((j) => j.mode === 'LIVE' && j.status === 'PUBLISHED');
  const withRev = published.filter((j) => Number(j.revenue_usd || 0) > 0);
  const withEng = published.filter((j) => (Number(j.comments_count || 0) + Number(j.reactions_count || 0)) > 0);

  let source = 'INBOX_WIN';
  let sourceLabel = 'Top bài Win trong kho (chưa có dữ liệu $ / tương tác trên Page)';
  let weighted = [];

  if (withRev.length >= 1) {
    source = 'REVENUE_USD';
    sourceLabel = `Tự học theo Thu nhập $ (${withRev.length} bài ra tiền)`;
    weighted = [...withRev]
      .sort((a, b) => Number(b.revenue_usd || 0) - Number(a.revenue_usd || 0))
      .slice(0, 15)
      .map((j) => ({ text: j.caption || '', weight: Math.max(1, Number(j.revenue_usd || 0) * 10) }));
  } else if (withEng.length >= 1) {
    source = 'PAGE_ENGAGEMENT';
    sourceLabel = `Tự học theo Tương tác thật trên Page (${withEng.length} bài)`;
    weighted = [...withEng]
      .sort((a, b) => (b.comments_count * 3 + b.reactions_count) - (a.comments_count * 3 + a.reactions_count))
      .slice(0, 15)
      .map((j) => ({ text: j.caption || '', weight: Math.max(1, Number(j.comments_count || 0) * 3 + Number(j.reactions_count || 0)) }));
  } else {
    weighted = [...inbox]
      .sort((a, b) => Number(b.comment_count || 0) - Number(a.comment_count || 0))
      .slice(0, 15)
      .map((p) => ({ text: `${p.source_caption || ''} ${p.source_group_name || ''}`, weight: Math.max(1, Number(p.comment_count || 0)) }));
  }

  const freq = new Map();
  for (const w of weighted) {
    const seenInDoc = new Set();
    for (const tok of extractTokens(w.text)) {
      if (seenInDoc.has(tok)) continue;
      seenInDoc.add(tok);
      freq.set(tok, (freq.get(tok) || 0) + w.weight);
    }
  }

  const keywords = [...freq.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12)
    .map(([k]) => k);

  return {
    source,
    sourceLabel,
    keywords,
    themeHint: keywords.length ? `Keep content cohesive with the Page's top-performing audience themes: ${keywords.slice(0, 8).join(', ')}.` : ''
  };
}

function scorePostAgainstDna(post, dna) {
  const cmtScore = Math.min(100, Number(post.comment_count || 0));
  if (!dna?.keywords?.length) return cmtScore;
  const hay = new Set(extractTokens(`${post.source_caption || ''} ${post.source_group_name || ''}`));
  let hits = 0;
  for (const k of dna.keywords) if (hay.has(k)) hits++;
  // Reward topical coherence strongly while still favoring high-comment winners
  return hits * 45 + cmtScore;
}

module.exports = { learnTopicDna, scorePostAgainstDna };
