// 대상 순서는 고정한다. 새 제품은 반드시 배열 뒤에 추가한다.
// 프로틴 4종(ID 1, 2, 4, 6)을 수집하며, ID 10·11(마이프로틴)은 수집 제외 대상이다.
export const SUPPLEMENT_TARGETS = Object.freeze([
  {
    supplementId: 1,
    name: '머슬팜 컴뱃 울트라 웨이',
    keyword: '머슬팜 컴뱃',
    expectedWeightGrams: 2270,
    requiredPatterns: [
      /(?:머슬팜|머슬파마|musclepharm)/i,
      /(?:컴뱃|컴배트|combat)/i,
      /(?:웨이|유청|whey)/i,
      /(?:초콜릿|초콜렛|초코|chocolate)/i,
    ],
    excludedPatterns: [
      /(?:바나나|딸기|바닐라|쿠키|크림|피넛|카푸치노|모카|banana|strawberry|vanilla|cookie)/i,
      /(?:아이솔레이트|isolate|게이너|gainer)/i,
    ],
  },
  {
    supplementId: 2,
    name: '신타6',
    keyword: 'BSN Syntha 6 chocolate',
    expectedWeightGrams: 2270,
    verifiedProductIds: [8775243446],
    requiredPatterns: [
      /(?:신타\s*-?\s*6|syntha\s*-?\s*6)/i,
      /(?:초콜릿|초콜렛|초코|chocolate)/i,
    ],
    excludedPatterns: [
      /(?:아이솔레이트|isolate|엣지|edge|콜드스톤|cold\s*stone)/i,
      /(?:바나나|딸기|바닐라|쿠키|피넛|banana|strawberry|vanilla|cookie)/i,
    ],
  },
  {
    supplementId: 4,
    name: '다이마타이즈 엘리트',
    keyword: '다이마타이즈 엘리트',
    expectedWeightGrams: 2300,
    verifiedProductIds: [9006613575],
    requiredPatterns: [
      /(?:다이마타이즈|dymatize)/i,
      /(?:엘리트|elite)/i,
      /(?:초콜릿|초콜렛|초코|chocolate)/i,
    ],
    excludedPatterns: [
      /(?:iso\s*100|하이드롤라이즈드|hydrolyzed|카제인|casein|게이너|gainer)/i,
      /(?:바나나|딸기|바닐라|쿠키|코코아\s*페블|banana|strawberry|vanilla|cookie)/i,
    ],
  },
  {
    supplementId: 6,
    name: '옵티멈 골드 스탠다드 웨이',
    keyword: '옵티멈 더블 리치 초콜릿',
    expectedWeightGrams: 2270,
    verifiedProductIds: [9788750068],
    requiredPatterns: [
      /(?:골드\s*스탠다드|골드\s*스탠더드|gold\s*standard)/i,
      /(?:더블\s*리치\s*초코|더블\s*리치\s*초콜릿|double\s*rich\s*chocolate)/i,
    ],
    excludedPatterns: [
      /(?:밀크\s*초콜릿|익스트림\s*밀크|extreme\s*milk|아이솔레이트|isolate|카제인|casein|게이너|gainer|플랜트|plant)/i,
    ],
  },
]);
