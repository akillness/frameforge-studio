const profiles = {
  'verified-news': {
    id: 'verified-news', label: '확인해봄 · 사실 뉴스', genre: '뉴스 · 확인된 사실',
    policy: '사실은 작성된 원문/출처에 한정합니다. 재연·예시 화면을 실제 사건 영상처럼 표시하지 말고, 출처와 광고·협찬 여부는 확인된 정보만 별도 입력하세요.',
    audioPolicy: '차분하고 명료한 내레이션을 권장합니다. BGM은 직접 권리가 확인된 음원만 사용하세요. 이 프로필은 음성·음악을 만들거나 첨부하지 않습니다.',
    stages: ['hook', 'fact', 'fact', 'fact', 'close'],
    motions: { hook: 'zoom-in', fact: 'pan-left', close: 'zoom-out' },
  },
  'psychology-insight': {
    id: 'psychology-insight', label: '심리 인사이트 · 설명/해석', genre: '심리 · 해석/인사이트',
    policy: '해석과 일반적 인사이트를 사실 뉴스와 구분합니다. 진단처럼 말하지 말고, 과학적 근거나 출처가 확인되지 않으면 단정하지 마세요. 출처와 광고·협찬 여부는 확인된 정보만 별도 입력하세요.',
    audioPolicy: '차분하고 따뜻한 내레이션을 권장합니다. BGM은 직접 권리가 확인된 음원만 사용하세요. 이 프로필은 음성·음악을 만들거나 첨부하지 않습니다.',
    stages: ['hook', 'insight', 'example', 'takeaway', 'close'],
    motions: { hook: 'zoom-in', insight: 'pan-right', example: 'pan-left', takeaway: 'zoom-in', close: 'zoom-out' },
  },
  'jelly-family-reenactment': {
    id: 'jelly-family-reenactment', label: '쩰리꾸미 · 재연/가족 이야기', genre: '재연 · 가족 이야기',
    policy: '재연과 가족 이야기는 허구·각색과 확인된 사실을 분리해 표시하세요. 실제 가족의 경험이나 사건이라고 가정하지 않습니다. 미성년자가 관련될 수 있는 경우 식별 정보·얼굴·사적 사연은 사용하지 말고, 실제 인물·촬영물·음성의 권리와 필요한 동의·프라이버시 허가는 별도로 확인하세요. 이 프로필은 권리나 동의를 보증하지 않습니다.',
    audioPolicy: '따뜻하고 차분한 내레이션을 권장합니다. 실제 인물의 음성·촬영물은 권리와 동의를 별도로 확인한 경우에만 사용하세요. BGM 권리도 별도 확인이 필요하며, 이 프로필은 음성이나 음악을 생성·첨부하지 않습니다.',
    stages: ['hook', 'context', 'reenactment', 'family', 'reflection', 'close'],
    motions: { hook: 'zoom-in', context: 'pan-left', reenactment: 'pan-left', family: 'pan-right', reflection: 'zoom-in', close: 'zoom-out' },
  },
  'unfinished-wish-lyrical-drama': {
    id: 'unfinished-wish-lyrical-drama', label: '미완성 소원 보관소 · 서정적 드라마', genre: '서정적 드라마 · 기억과 여운',
    policy: '이야기·기억·미완결된 소원과 여운에 초점을 둡니다. 허구를 실제 회고나 실화라고 포장하지 말고, 사실 요소는 확인된 출처와 허구적 장면을 분리해 표시하세요. 실존 인물·가족·미성년자·개인정보를 사용한다고 가정하지 않으며, 실제 자료의 권리와 동의는 별도로 확인해야 합니다.',
    audioPolicy: '절제되고 서정적인 분위기를 권장합니다. 실제 인물의 음성·촬영물과 BGM은 권리·동의를 별도로 확인한 경우에만 사용하세요. 이 프로필은 음성이나 음악을 생성·첨부하지 않습니다.',
    stages: ['hook', 'memory', 'turn', 'wish', 'afterglow', 'close'],
    motions: { hook: 'zoom-in', memory: 'pan-left', turn: 'zoom-in', wish: 'pan-right', afterglow: 'zoom-out', close: 'zoom-out' },
  },
};

const stageLabels = { hook: '도입', fact: '확인된 사실', insight: '해석', example: '예시', takeaway: '정리', context: '맥락', reenactment: '재연', family: '가족 이야기', reflection: '성찰', memory: '기억', turn: '전환', wish: '소원', afterglow: '여운', close: '마무리' };
const motions = new Set(['none', 'zoom-in', 'zoom-out', 'pan-left', 'pan-right']);

export function profileFor(id) {
  return profiles[id] || null;
}

export function listDirectionProfiles() {
  return Object.values(profiles).map(profile => ({ ...profile, stages: [...profile.stages], motions: { ...profile.motions } }));
}

export function deriveTimedCaptions(text, duration) {
  if (typeof text !== 'string' || !text.trim() || !Number.isFinite(duration) || duration <= 0) return [];
  const chunks = text.trim().split(/(?<=[.!?。！？])\s+/u).filter(Boolean);
  let segments = chunks.flatMap(chunk => {
    if (chunk.length <= 32) return [chunk];
    const parts = chunk.match(/.{1,32}(?:\s+|$)/gu) || [chunk];
    return parts.map(part => part.trim()).filter(Boolean);
  });
  const cueCount = Math.min(200, Math.max(1, Math.floor(duration * 100)));
  if (segments.length > cueCount) {
    const grouped = Array.from({ length: cueCount }, () => []);
    segments.forEach((segment, index) => grouped[Math.min(cueCount - 1, Math.floor(index * cueCount / segments.length))].push(segment));
    segments = grouped.map(group => group.join(' '));
  }
  const totalWeight = segments.reduce((sum, segment) => sum + segment.length, 0);
  if (!totalWeight) return [];
  let elapsed = 0;
  return segments.map((segment, index) => {
    const start = Math.round(elapsed * 100) / 100;
    if (index === segments.length - 1) return { start, end: duration, text: segment };
    const remaining = segments.length - index - 1;
    const maxEnd = duration - remaining * 0.01;
    const idealEnd = elapsed + duration * segment.length / totalWeight;
    elapsed = Math.min(maxEnd, Math.max(elapsed + 0.01, Math.round(idealEnd * 100) / 100));
    return { start, end: elapsed, text: segment };
  });
}

export function applyDirectionProfile(episode, profileId) {
  const profile = profileFor(profileId);
  if (!profile) throw new Error('연출 프로필을 찾을 수 없습니다.');
  const scenes = Array.isArray(episode?.scenes) ? episode.scenes : [];
  if (!scenes.length) throw new Error('적용할 장면이 없습니다.');
  const duration = scenes.reduce((sum, scene) => sum + Number(scene.duration || 0), 0);
  const durationBand = duration < 30 ? 'short' : duration <= 60 ? 'standard' : 'long';
  return {
    ...structuredClone(episode),
    scenes: scenes.map((scene, index) => {
      const stage = profile.stages.length === 1 || index === 0 ? profile.stages[0] : index === scenes.length - 1 ? 'close' : profile.stages[Math.min(index, profile.stages.length - 2)];
      const cameraMove = profile.motions[stage] || (index % 2 ? 'pan-left' : 'pan-right');
      const next = {
        ...structuredClone(scene),
        direction: { profileId: profile.id, genre: profile.genre, durationBand, stage, stageLabel: stageLabels[stage] || stage, cameraMove },
      };
      if (!Array.isArray(scene.captions) && typeof scene.text === 'string' && scene.text.trim()) next.captions = deriveTimedCaptions(scene.text, Number(scene.duration));
      return next;
    }),
  };
}

export function cameraMotionFilter(motion, width, height, duration) {
  if (!motions.has(motion) || motion === 'none') return '';
  if (![width, height, duration].every(Number.isFinite) || width < 1 || height < 1 || duration <= 0) throw new Error('잘못된 카메라 연출 렌더 설정입니다.');
  const frames = Math.max(1, Math.round(duration * 30));
  const progress = `min(on/${frames},1)`;
  const zoom = motion === 'zoom-out' ? `1.06-0.06*${progress}` : `1+0.06*${progress}`;
  const pan = motion === 'pan-left'
    ? `(iw-iw/zoom)*${progress}`
    : motion === 'pan-right'
      ? `(iw-iw/zoom)*(1-${progress})`
      : 'iw/2-(iw/zoom/2)';
  const y = 'ih/2-(ih/zoom/2)';
  return `,zoompan=z='${zoom}':x='${pan}':y='${y}':d=1:s=${Math.round(width)}x${Math.round(height)}:fps=30`;
}
