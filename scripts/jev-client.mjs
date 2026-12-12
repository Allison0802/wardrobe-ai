import { TypeSafeClient, score, noul } from '@typesafe-ai/sdk';
import { decisionMetadata, findSimilarOwned, findCompatibilityContext } from './wardrobe-retrieval.mjs';

const RUBRICS = {
  Compatibility: ['Very hard to pair with the owned wardrobe', 'Few plausible combinations', 'Several workable combinations', 'Integrates broadly', 'Integrates very broadly across multiple owned categories'],
  Use: ['Very narrow/rare plausible wear', 'Occasional use', 'Regular use across several plausible contexts', 'Frequent use across many contexts', 'Strong recurring-use potential'],
  Distinctiveness: ['Near-duplicate of owned items', 'Mostly redundant', 'Some overlap but adds a meaningful difference', 'Clearly adds a new look/role', 'Fills a clear wardrobe gap or adds a substantially new role'],
  Value: ['Very little incremental wardrobe benefit for the asking price', 'Weak benefit for price', 'Reasonable benefit for price', 'Strong benefit for price', 'Exceptionally strong wardrobe benefit for price'],
};
const RULES = 'Judge only from `candidate`, `similarItems`, and `compatibilityItems` metadata. Do not invent lifestyle history or unseen details. Treat each question independently. ';
const SIMILARITY_RUBRIC = ['Very different', 'Slightly similar', 'Moderately similar', 'Very similar', 'Near-duplicate'];

export function buildPurchaseRequest({ candidate, askingPrice, currency, similarItems = [], compatibilityItems = [] }) {
  if (typeof askingPrice !== 'number' || !Number.isFinite(askingPrice) || askingPrice <= 0) throw new Error('A finite positive askingPrice is required');
  if (typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency)) throw new Error('An uppercase three-letter currency code is required');
  if (!Array.isArray(similarItems) || !Array.isArray(compatibilityItems)) throw new Error('Owned context must be arrays');
  const metadata = decisionMetadata(candidate);
  const project = ({ id, metadata: itemMetadata }) => ({ id, metadata: itemMetadata });
  const state = {
    candidate: metadata, askingPrice, currency,
    similarItems: findSimilarOwned(metadata, similarItems).map(project),
    compatibilityItems: findCompatibilityContext(metadata, compatibilityItems).map(project),
  };
  for (const items of [state.similarItems, state.compatibilityItems]) {
    if (new Set(items.map((item) => item.id)).size !== items.length) throw new Error('Owned context IDs must be unique');
  }
  const questions = Object.fromEntries(Object.entries(RUBRICS).map(([name, rubric]) => [name, score(
    RULES + `Rate ${name} for the candidate.` + (name === 'Value' ? ' Use `askingPrice` and `currency` to judge personal wardrobe value only, never market-price fairness, brand quality, construction quality, or durability.' : ''), rubric,
  )]));
  state.similarItems.forEach((item, index) => {
    questions[`similar_${index}`] = score(RULES + `How semantically similar is the candidate to \`similarItems.${index}.metadata\`?`,
      SIMILARITY_RUBRIC);
  });
  state.compatibilityItems.forEach((item, index) => {
    questions[`compatible_${index}`] = noul(RULES + `Can the candidate and \`compatibilityItems.${index}.metadata\` plausibly be worn together in an outfit?`, {
      true: 'Their roles, colors, style, and physical attributes support a plausible outfit pairing',
      false: 'Their roles, colors, style, or physical attributes make the outfit pairing implausible',
    });
  });
  return { state, questions };
}

const probability = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
export function scoreResult(answer, rubric) {
  if (answer?.type !== 'score' || !Number.isFinite(answer.score) || answer.score < 0 || answer.score > 4 || !probability(answer.confidence)
    || !answer.probabilities || Array.isArray(answer.probabilities) || Object.keys(answer.probabilities).length !== 5
    || ![0, 1, 2, 3, 4].every((key) => probability(answer.probabilities[key]))
    || Math.abs(Object.values(answer.probabilities).reduce((sum, value) => sum + value, 0) - 1) > 0.001) {
    throw new Error('Malformed JEV Score response');
  }
  return { score: answer.score + 1, confidence: answer.confidence,
    probabilities: Object.fromEntries([0, 1, 2, 3, 4].map((key) => [key + 1, answer.probabilities[key]])),
    legend: Object.fromEntries(rubric.map((label, index) => [index + 1, label])),
    uncertain: answer.confidence < 0.70 };
}

export async function evaluatePurchase(input, { client, apiKey, model } = {}) {
  const request = buildPurchaseRequest(input);
  const service = client ?? new TypeSafeClient({ apiKey: apiKey ?? process.env.TYPESAFE_API_KEY });
  const response = await service.systemOne({ ...request, ...(model ? { model } : {}) });
  const answers = response?.answers;
  if (!answers || !Object.keys(request.questions).every((key) => Object.hasOwn(answers, key))) throw new Error('Missing JEV answers');
  const dimensions = Object.fromEntries(Object.keys(RUBRICS).map((name) => [name, scoreResult(answers[name], RUBRICS[name])]));
  const facts = new Map(findSimilarOwned(request.state.candidate, request.state.similarItems).map((item) => [item.id, item.matchFacts]));
  const closestItems = request.state.similarItems.map((item, index) => ({ id: item.id, ...scoreResult(answers[`similar_${index}`], SIMILARITY_RUBRIC), matchFacts: facts.get(item.id) }))
    .sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).slice(0, 5);
  const items = request.state.compatibilityItems.map((item, index) => {
    const answer = answers[`compatible_${index}`];
    if (answer?.type !== 'noul' || !probability(answer.noul)) throw new Error('Malformed JEV Noul response');
    return { id: item.id, probability: answer.noul, status: answer.noul >= 0.75 ? 'compatible' : answer.noul <= 0.25 ? 'incompatible' : 'uncertain' };
  });
  return { dimensions, closestItems, compatibility: {
    confirmedCount: items.filter((item) => item.status === 'compatible').length,
    uncertainCount: items.filter((item) => item.status === 'uncertain').length,
    evaluatedCount: items.length, items,
  }, askingPrice: request.state.askingPrice, currency: request.state.currency };
}
