// A dependency-free executable workflow editor. Knowledge graph remains separate.
import {workflowChanges,nodeChanges,changesHtml,displayValue,historyReason,createDraftHistory} from './history.js';
import {createContextMenu,installInfoTooltips} from './context-menu.js';
import {effectiveOutput, diffNodeOutputs, summarizeRun} from './run-diff.js';
const TYPES = {
  trend:{name:'트렌드 수집',icon:'↗',summary:'Google RSS · 관심 키워드',color:'#0f9d8a'},
  news:{name:'뉴스 검색',icon:'📰',summary:'키워드 · 뉴스 시나리오 소재',color:'#0b8bd1'},
  research:{name:'리서치 정리',icon:'⌕',summary:'소재와 출처 · 제작 맥락',color:'#5b5fe0'},
  script:{name:'대본 작성',icon:'✳',summary:'Studio / 외부 에이전트',color:'#7c4ddb'},
  storyboard:{name:'스토리보드',icon:'▦',summary:'대본을 편집 가능한 장면으로',color:'#c98a0b'},
  layout:{name:'레이아웃 연출',icon:'⊞',summary:'상단 이미지·중단 영상·HTML 오버레이 배치',color:'#e0700f'},
  generate:{name:'Higgsfield 생성',icon:'✦',summary:'모델로 장면·슬롯 영상 / 이미지 생성',color:'#d63f8c'},
  render:{name:'영상 렌더',icon:'▶',summary:'FFmpeg 다중 레이어 · MP4 생성',color:'#e0484f'},
  review:{name:'사람의 검토',icon:'✓',summary:'검토 대기 · 자동 게시 없음',color:'#3466e6'},
  publish:{name:'플랫폼 공개',icon:'☁',summary:'승인된 후보 · 채널 OAuth · 공개 확인',color:'#139a68'},
};
const TYPE_ORDER = Object.keys(TYPES);
const STATUS = {queued:'대기',pending:'대기',running:'실행 중',completed:'완료',succeeded:'완료',failed:'실패',cancelled:'취소됨',cancelling:'취소 요청됨',skipped:'건너뜀',awaiting_review:'사람의 검토 대기'};
STATUS.approved='승인됨';
STATUS.changes_requested='수정 요청';
const LIVE = new Set(['queued','pending','running','cancelling']);
export const WIDTH = 210;
export const HEIGHT = 140;
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
async function checkFailedMediaPreview(media) {
  const figure=media?.closest?.('figure[data-media-preview]'),message=figure?.querySelector('[data-media-error]'),src=media?.getAttribute?.('src');
  if(!figure||!message||!src||!/^\/api\/(uploads|exports)\/[a-zA-Z0-9_-]+\.(png|jpe?g|webp|gif|mp4|webm|mov|mp3|wav|ogg)$/i.test(src))return;
  let state='미디어 파일을 표시하지 못했습니다.';
  try {
    const response=await fetch(src,{method:'HEAD',credentials:'same-origin',cache:'no-store'});
    state=response.status===404?'저장된 미디어 파일을 찾지 못했습니다 (HTTP 404).':!response.ok?`미디어 파일 확인 실패 (HTTP ${response.status}).`:'파일은 존재하지만 브라우저에서 재생할 수 없습니다.';
  } catch { state='미디어 파일에 연결할 수 없습니다.'; }
  if(!figure.isConnected)return;
  figure.dataset.mediaState='error';message.textContent=`${state} · ${src}`;message.hidden=false;
}
function markLoadedMediaPreview(media) {
  const figure=media?.closest?.('figure[data-media-preview]');
  if(!figure)return;
  figure.dataset.mediaState='ready';
  const message=figure.querySelector('[data-media-error]');if(message)message.hidden=true;
}
if(typeof document!=='undefined') {
  document.addEventListener('error',event=>{if(event.target?.matches?.('[data-node-result-media]'))void checkFailedMediaPreview(event.target);},true);
  document.addEventListener('loadeddata',event=>markLoadedMediaPreview(event.target),true);
  document.addEventListener('load',event=>markLoadedMediaPreview(event.target),true);
}
const copy = value => structuredClone(value);
const newId = () => crypto.randomUUID();
const stamp = value => value ? new Date(value).toLocaleString('ko-KR',{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'}) : '';
const NODE_STATE_LABELS = {running:'실행 중',queued:'대기',failed:'실패',changes_requested:'수정 요청',cancelled:'취소됨',awaiting_review:'검토 대기',approved:'승인됨',completed:'완료',stale:'갱신 필요',skipped:'건너뜀',idle:'미실행'};
// Pure precedence table (contract 2.1): user-skip > running/queued > failed > stale > awaiting_review/approved/completed (incl. retained) > idle.
// Works on any nodeRun record (live or historical) so history/diff rendering can reuse it.
function nodeRunState(record, isUserSkipped = false) {
  if (isUserSkipped) return {state:'skipped', label:NODE_STATE_LABELS.skipped};
  if (record) {
    if (['running','cancelling'].includes(record.status)) return {state:'running', label:NODE_STATE_LABELS.running};
    if (['queued','pending'].includes(record.status)) return {state:'queued', label:NODE_STATE_LABELS.queued};
    const effective = record.status==='skipped' ? record.retainedStatus : record.status;
    if (effective==='failed') return {state:'failed', label:NODE_STATE_LABELS.failed};
    if (effective==='changes_requested') return {state:'changes_requested', label:NODE_STATE_LABELS.changes_requested};
    if (effective==='cancelled') return {state:'cancelled', label:NODE_STATE_LABELS.cancelled};
    if (record.staleFrom) return {state:'stale', label:NODE_STATE_LABELS.stale};
    if (effective==='awaiting_review' || effective==='approved') return {state:effective, label:NODE_STATE_LABELS[effective]};
    if (['completed','succeeded','reused'].includes(effective)) return {state:'completed', label:NODE_STATE_LABELS.completed};
  }
  return {state:'idle', label:NODE_STATE_LABELS.idle};
}

// Historical-run provenance text for a single nodeRun record (contract 2.5's 4-state summary vocabulary).
function resultProvenance(record) {
  if (!record) return null;
  const sourceRun = record.reusedFrom || record.retainedFrom || record.staleFrom;
  const source = sourceRun ? ` · 출처 실행 ${sourceRun}` : ' · 출처 미기록';
  if (record.status === 'skipped') {
    if (record.skipReason === 'user') return '사용자 건너뜀';
    if (record.retainedOutput !== null && record.retainedOutput !== undefined || record.hasRetainedOutput === true) return `저장 결과 재사용 · 이번 실행에서는 실행하지 않고 보존${source}`;
    if (record.staleFrom) return `갱신 필요${source}`;
    return '이번 실행에서 실행되지 않음';
  }
  if (record.reused === true) return `저장 결과 재사용 · 이번 실행의 입력으로 사용${source}`;
  return record.output !== undefined || record.hasOutput === true ? '이번 실행에서 출력 생성' : '이번 실행에서 실행됨';
}

// Maps a nodeRun's raw error to displayable Korean text (contract 2.5): the legacy
// English "not selected" sentinel is never rendered; the cascade sentinel gets a Korean
// label; any other server error passes through (still escaped by the caller).
function historyErrorText(error) {
  if (!error || error === 'Node was not selected for this execution') return '';
  if (error === 'A connected upstream node failed') return '선행 노드 실패로 중단됨';
  return error;
}

function nodeLogsText(record) {
  const value = record?.logs ?? record?.log ?? record?.output?.logs ?? record?.output?.log ?? record?.retainedOutput?.logs ?? record?.retainedOutput?.log;
  if (value === undefined || value === null || value === '') return '';
  const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  return text.length > 12000 ? `${text.slice(0, 12000)}\n… 로그가 길어 뒤를 생략했습니다.` : text;
}

function nodeLogsHtml(record) {
  const logs = nodeLogsText(record);
  return logs ? `<details class="history-advanced" data-testid="node-result-logs"><summary>실행 로그</summary><pre class="history-snapshot">${escapeHtml(logs)}</pre></details>` : '';
}

function defaultNodeConfig(type, defaultModel = 'seedance_2_5') {
  if (type === 'script') return {agent:'studio',prompt:''};
  if (type === 'news') return {query:'',keywords:'',maxArticles:5,source:'all'};
  if (type === 'layout') return {preset:'top-image-mid-video',topSlotRole:'image-gen',midSlotRole:'video-bg',enableSubtitles:true,enableHtmlOverlay:true,autoPrompts:true};
  if (type === 'generate') return {model:defaultModel,prompt:'',params:{},sceneIndex:0};
  if (type === 'publish') return {platform:'youtube',visibility:'public',autoAttachExport:false,titleTemplate:''};
  return {};
}

function initialGraph() {
  const baseTypes = ['trend','research','script','storyboard','render','review'];
  const nodes = baseTypes.map((type,index)=>({id:newId(),type,x:50 + index % 3 * 285,y:65 + Math.floor(index / 3) * 230,config:defaultNodeConfig(type)}));
  return {name:'새 제작 워크플로우',nodes,edges:nodes.slice(1).map((node,index)=>({id:newId(),source:nodes[index].id,target:node.id}))};
}

export function fullPipelineGraph(defaultModel = 'seedance_2_5') {
  const nodes = TYPE_ORDER.map((type,index)=>({id:newId(),type,x:50 + index % 4 * 270,y:60 + Math.floor(index / 4) * 210,config:defaultNodeConfig(type, defaultModel)}));
  return {name:'엔드투엔드 제작·업로드 파이프라인',nodes,edges:nodes.slice(1).map((node,index)=>({id:newId(),source:nodes[index].id,target:node.id}))};
}

// Match graph.mjs: stop EACH incoming path at its nearest producer of the requested role.
function upstreamBoundary(nodes, edges, nodeId, type) {
  const byId=new Map(nodes.map(node=>[node.id,node])),found=new Set(),seen=new Set([nodeId]),stack=[nodeId];
  while(stack.length) {
    const current=stack.pop();
    for(const edge of edges) {
      if(edge.target!==current || seen.has(edge.source)) continue;
      seen.add(edge.source);
      if(byId.get(edge.source)?.type===type) found.add(edge.source);
      else stack.push(edge.source);
    }
  }
  return [...found].map(id=>byId.get(id));
}

function graphOrder(nodes, edges) {
  const degree=new Map(nodes.map(node=>[node.id,0])),out=new Map(nodes.map(node=>[node.id,[]]));
  for(const edge of edges) if(degree.has(edge.source) && degree.has(edge.target)) {degree.set(edge.target,degree.get(edge.target)+1);out.get(edge.source).push(edge.target);}
  const ready=[...degree.keys()].filter(id=>degree.get(id)===0).sort(),order=[];
  while(ready.length) {const id=ready.shift();order.push(id);for(const target of out.get(id)) {degree.set(target,degree.get(target)-1);if(degree.get(target)===0){ready.push(target);ready.sort();}}}
  return order;
}

export function workflowErrors(workflow) {
  if (!workflow) return ['워크플로우를 먼저 만드세요.'];
  const errors=[],nodes=Array.isArray(workflow.nodes)?workflow.nodes:[],edges=Array.isArray(workflow.edges)?workflow.edges:[];
  if (!workflow.name?.trim()) errors.push('워크플로우 이름을 입력하세요.');
  if (!nodes.length || nodes.length>128) errors.push('노드는 1–128개여야 합니다.');
  if (edges.length>256) errors.push('연결은 256개까지 사용할 수 있습니다.');
  const validId=id=>typeof id==='string' && /^[a-zA-Z0-9_-]{1,80}$/.test(id);
  const ids=new Set(nodes.map(node=>node.id)),edgeIds=new Set(),pairs=new Set(),undirected=new Map(nodes.map(node=>[node.id,[]]));
  if(ids.size!==nodes.length) errors.push('노드 ID가 중복됩니다.');
  for(const node of nodes) {
    if(!validId(node.id)) errors.push('유효한 노드 ID를 사용하세요.');
    if(TYPE_ORDER.includes(node.id)&&node.id!==node.type)errors.push('노드 ID가 다른 역할 이름을 가릴 수 없습니다.');
    if(!TYPES[node.type]) errors.push('지원하지 않는 노드 종류입니다.');
    if(!Number.isFinite(node.x)||!Number.isFinite(node.y)||Math.abs(node.x)>100000||Math.abs(node.y)>100000) errors.push('노드 좌표는 ±100000 이내의 유한한 수여야 합니다.');
  }
  for(const edge of edges) {
    if(!validId(edge.id)||edgeIds.has(edge.id)) errors.push('연결 ID가 유효하지 않거나 중복됩니다.');
    edgeIds.add(edge.id);
    if(!ids.has(edge.source)||!ids.has(edge.target)) {errors.push('존재하지 않는 노드 연결이 있습니다.');continue;}
    if(edge.source===edge.target) errors.push('노드를 자기 자신에 연결할 수 없습니다.');
    const pair=JSON.stringify([edge.source,edge.target]);
    if(pairs.has(pair)) errors.push('중복 연결이 있습니다.');
    pairs.add(pair);undirected.get(edge.source).push(edge.target);undirected.get(edge.target).push(edge.source);
  }
  if(graphOrder(nodes,edges).length!==nodes.length) errors.push('순환 연결은 실행할 수 없습니다.');
  if(nodes.length) {const seen=new Set(),stack=[nodes[0].id];while(stack.length){const id=stack.pop();if(seen.has(id))continue;seen.add(id);stack.push(...(undirected.get(id)||[]));}if(seen.size!==nodes.length)errors.push('모든 노드를 하나의 실행 흐름으로 연결하세요.');}
  const requireBoundary=(node,type)=>{const matches=upstreamBoundary(nodes,edges,node.id,type);if(matches.length!==1)errors.push(`${node.label||node.id}: ${TYPES[type].name} 선행 경계가 ${matches.length?'모호합니다':'없습니다'}.`);return matches.length===1?matches[0]:null;};
  for(const node of nodes) {
    if(node.type==='storyboard') requireBoundary(node,'script');
    if(['layout','generate'].includes(node.type)) {
      requireBoundary(node,'storyboard');
      const seen=new Set(),stack=[node.id];while(stack.length){const id=stack.pop();if(seen.has(id))continue;seen.add(id);for(const edge of edges)if(edge.source===id)stack.push(edge.target);}
      if(!nodes.some(item=>item.type==='render'&&seen.has(item.id)))errors.push(`${node.id}: 영상 렌더로 연결하세요.`);
    }
    if(node.type==='review') requireBoundary(node,'render');
    if(node.type==='publish') {const review=requireBoundary(node,'review'),render=requireBoundary(node,'render');if(review&&render){const reviewed=upstreamBoundary(nodes,edges,review.id,'render');if(reviewed.length!==1||reviewed[0].id!==render.id)errors.push(`${node.id}: 검토와 렌더 후보가 다릅니다.`);}}
    if(['research','script'].includes(node.type)) for(const type of ['news','trend']) if(upstreamBoundary(nodes,edges,node.id,type).length>1)errors.push(`${node.id}: ${TYPES[type].name} 선행 경계가 모호합니다.`);
  }
  return [...new Set(errors)];
}

export function addWorkflowNode(workflow, type, { id = newId(), x = 30, y = 30, label = '', config = {}, afterNodeId = null, link = true } = {}) {
  if(!workflow||!TYPES[type])throw new Error('지원하지 않는 노드 종류입니다.');
  if(workflow.nodes.length>=128)throw new Error('노드는 128개까지 사용할 수 있습니다.');
  if(workflow.nodes.some(node=>node.id===id))throw new Error('노드 ID가 중복됩니다.');
  const nodes=[...workflow.nodes],stageIndex=TYPE_ORDER.indexOf(type);
  let anchor=afterNodeId?nodes.find(node=>node.id===afterNodeId):null;
  if(afterNodeId&&!anchor)throw new Error('선택한 노드 또는 대상을 찾을 수 없습니다.');
  // For an unselected insertion, infer an anchor only when that role is unique.
  if(!anchor && link) {const candidates=nodes.filter(node=>TYPE_ORDER.indexOf(node.type)<=stageIndex);const rank=Math.max(-1,...candidates.map(node=>TYPE_ORDER.indexOf(node.type)));const nearest=candidates.filter(node=>TYPE_ORDER.indexOf(node.type)===rank);if(nearest.length===1)anchor=nearest[0];}
  let edges=[...(workflow.edges||[])];
  let successor=null;
  if(!anchor && link && nodes.length && nodes.every(node=>TYPE_ORDER.indexOf(node.type)>stageIndex)) {
    const rank=Math.min(...nodes.map(node=>TYPE_ORDER.indexOf(node.type)));
    const nearest=nodes.filter(node=>TYPE_ORDER.indexOf(node.type)===rank);
    if(nearest.length===1 && !edges.some(edge=>edge.target===nearest[0].id))successor=nearest[0];
  }
  const node={id,type,x:Math.max(0,Number(x)||0),y:Math.max(0,Number(y)||0),...(label.trim()?{label:label.trim()}:{}),config:copy(config)};
  if(anchor) {
    const outgoing=edges.filter(edge=>edge.source===anchor.id);
    edges=edges.filter(edge=>edge.source!==anchor.id);
    edges.push({id:newId(),source:anchor.id,target:id},...outgoing.map(edge=>({...edge,source:id})));
  } else if(successor) edges.push({id:newId(),source:id,target:successor.id});
  if(edges.length>256)throw new Error('연결은 256개까지 사용할 수 있습니다.');
  nodes.splice(anchor?nodes.indexOf(anchor)+1:successor?nodes.indexOf(successor):nodes.length,0,node);
  return {...workflow,nodes,edges};
}

export const NODE_PLACEMENT_MARGIN = 40;

// Border cells of the (2*ring+1)x(2*ring+1) square centered on the origin, walked
// clockwise from the top-left corner -- used by findWorkflowNodeSlot's phase-1 search.
function ringOffsets(ring) {
  const offsets = [];
  for (let dx = -ring; dx <= ring; dx++) offsets.push([dx, -ring]);
  for (let dy = -ring + 1; dy <= ring; dy++) offsets.push([ring, dy]);
  for (let dx = ring - 1; dx >= -ring; dx--) offsets.push([dx, ring]);
  for (let dy = ring - 1; dy >= -ring + 1; dy--) offsets.push([-ring, dy]);
  return offsets;
}

// Free-slot search for a NEWLY CREATED node (add-node / scene generation). NOT used for
// repositioning an EXISTING node -- drag/arrow-key moves use introducesNewOverlap below
// instead, which reverts a move rather than relocating it, so direct manipulation never
// jumps a node away from where the user actually dropped/nudged it.
// Phase 1: starting at `desired`, expands outward ring by ring (fast; keeps the new node
// visually near its anchor) for positions whose width x height footprint clears every
// existing node's real footprint by >= `margin` on some axis.
// Phase 2 (only reached if phase 1's `maxRing` rings are all blocked): an EXHAUSTIVE scan
// of every grid-aligned point across the full [minX,maxX]x[minY,maxY] bounds at the same
// width+margin / height+margin spacing. This is a complete search of that grid by
// construction (plain nested loop over every column/row), so if it also finds nothing, no
// collision-free grid-aligned slot exists in bounds -- `maxCells` just caps the loop so a
// pathological tiny-margin/huge-bounds options object can't hang instead of returning.
// Returns null on total exhaustion. Callers MUST treat null as "no space available" and
// must NOT fall back to the colliding `desired` point -- leave the existing graph
// unmutated and surface an explicit error instead.
// Pure: only reads `nodes`, never mutates it; every saved node's existing x/y is
// untouched regardless of outcome.
export function findWorkflowNodeSlot(nodes, desired = {}, {width = WIDTH, height = HEIGHT, margin = NODE_PLACEMENT_MARGIN, minX = 0, minY = 0, maxX = 10000, maxY = 10000, maxRing = 64, maxCells = 20000} = {}) {
  const obstacles = Array.isArray(nodes) ? nodes.filter(node => Number.isFinite(node?.x) && Number.isFinite(node?.y)) : [];
  const clampX = x => Math.max(minX, Math.min(maxX, x));
  const clampY = y => Math.max(minY, Math.min(maxY, y));
  const free = (x, y) => obstacles.every(node => x >= node.x + width + margin || node.x >= x + width + margin || y >= node.y + height + margin || node.y >= y + height + margin);
  const baseX = clampX(Math.round(Number(desired.x) || 0)), baseY = clampY(Math.round(Number(desired.y) || 0));
  if (free(baseX, baseY)) return {x: baseX, y: baseY};
  const stepX = Math.max(1, width + margin), stepY = Math.max(1, height + margin);
  for (let ring = 1; ring <= maxRing; ring++) {
    for (const [dx, dy] of ringOffsets(ring)) {
      const x = clampX(baseX + dx * stepX), y = clampY(baseY + dy * stepY);
      if (free(x, y)) return {x, y};
    }
  }
  const cols = Math.floor((maxX - minX) / stepX) + 1, rows = Math.floor((maxY - minY) / stepY) + 1;
  if (!(cols > 0 && rows > 0) || cols * rows > maxCells) return null;
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const x = clampX(minX + col * stepX), y = clampY(minY + row * stepY);
      if (free(x, y)) return {x, y};
    }
  }
  return null;
}

// True rectangle intersection (margin 0 -- real pixel overlap, distinct from
// findWorkflowNodeSlot's comfortable placement `margin`). Touching edges do not count.
function rectsOverlap(ax, ay, bx, by, width = WIDTH, height = HEIGHT) {
  return ax < bx + width && bx < ax + width && ay < by + height && by < ay + height;
}

// Direct-manipulation guard for an EXISTING node's drag, arrow-key or coordinate move
// (not used for new-node placement -- see findWorkflowNodeSlot above). Returns true only when moving
// from (fromX,fromY) to (toX,toY) would create a brand-new full overlap with a node that
// was NOT already overlapping at the pre-move position -- i.e. the move genuinely stacks
// the node onto a previously-clear neighbor. A pair that was already overlapping (legacy
// data, or mid-rearrange) stays exempt so it can keep moving/escaping freely; this never
// blocks a node from moving relative to a node it already overlapped. Callers revert to
// `fromX,fromY` on true rather than relocating elsewhere, so a rejected move always lands
// back exactly where the user started it, never at some other free slot.
// Pure; never mutates `others`.
export function introducesNewOverlap(fromX, fromY, toX, toY, others, {width = WIDTH, height = HEIGHT} = {}) {
  const obstacles = Array.isArray(others) ? others.filter(node => Number.isFinite(node?.x) && Number.isFinite(node?.y)) : [];
  const before = new Set(obstacles.filter(node => rectsOverlap(fromX, fromY, node.x, node.y, width, height)).map(node => node.id));
  return obstacles.some(node => rectsOverlap(toX, toY, node.x, node.y, width, height) && !before.has(node.id));
}

const blueprintIdle = () => ({status:'idle',proposal:null,errors:[],changes:[],error:'',applyError:'',topicError:'',key:'',epoch:0,revision:0});
const blueprintFormIdle = () => ({topic:'',style:'explainer',includeGeneration:false,includePublish:false});
const paletteIdle = () => ({query:'',type:TYPE_ORDER[0],defaultType:TYPE_ORDER[0],point:null,label:'',afterNodeId:null});

const FLOW_EVENT_LABELS = {
  'workflow.node_started':'단계 시작',
  'workflow.node_completed':'단계 완료',
  'workflow.node_failed':'단계 실패',
  'workflow.completed':'실행 완료',
  'workflow.failed':'실행 실패',
  'workflow.cancelled':'실행 취소',
  'workflow.awaiting_review':'사람의 검토 대기',
  'workflow.approved':'검토 승인됨',
  'workflow.changes_requested':'수정 요청됨',
  'workflow.reviewed':'검토 기록됨',
};
function formatFlowEventLabel(type) {
  return FLOW_EVENT_LABELS[type] || String(type || '이벤트');
}

function computeExecutionWaves(nodes, edges) {
  const list = Array.isArray(nodes) ? nodes : [], links = Array.isArray(edges) ? edges : [];
  const byId = new Map(list.map(node => [node.id, node]));
  const ids = [...byId.keys()];
  const parents = new Map(ids.map(id => [id, []])), children = new Map(ids.map(id => [id, []])), pairs = new Set();
  for (const edge of links) {
    if (!edge || edge.source === edge.target || !byId.has(edge.source) || !byId.has(edge.target)) continue;
    const key = `${String(edge.source).length}:${edge.source}->${edge.target}`;
    if (pairs.has(key)) continue;
    pairs.add(key);
    children.get(edge.source).push(edge.target);
    parents.get(edge.target).push(edge.source);
  }
  const sorted = [...ids].sort((a, b) => String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0);
  const remaining = new Map(ids.map(id => [id, parents.get(id).length])), depth = new Map(), settled = new Set(), order = [];
  const queue = [];
  for (const id of sorted) if (remaining.get(id) === 0) { settled.add(id); queue.push(id); }
  let head = 0, cursor = 0;
  while (order.length < ids.length) {
    if (head >= queue.length) {
      while (cursor < sorted.length && settled.has(sorted[cursor])) cursor++;
      if (cursor >= sorted.length) break;
      settled.add(sorted[cursor]);
      queue.push(sorted[cursor]);
    }
    const id = queue[head++], level = depth.get(id) ?? 0;
    depth.set(id, level);
    order.push(id);
    for (const child of children.get(id)) {
      if (settled.has(child)) continue;
      depth.set(child, Math.max(depth.get(child) ?? 0, level + 1));
      remaining.set(child, remaining.get(child) - 1);
      if (remaining.get(child) === 0) { settled.add(child); queue.push(child); }
    }
  }
  const layers = [];
  for (const id of order) (layers[depth.get(id) ?? 0] ||= []).push(byId.get(id));
  return layers.filter(Boolean).map((waveNodes, index) => {
    waveNodes.sort((a, b) => {
      const rank = TYPE_ORDER.indexOf(a.type) - TYPE_ORDER.indexOf(b.type);
      if (rank !== 0) return rank;
      return String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0;
    });
    return { index, label: `Stage ${String(index + 1).padStart(2, '0')}`, nodes: waveNodes };
  });
}

function describeFlowActor(node) {
  const type = node?.type;
  const config = node?.config && typeof node.config === 'object' ? node.config : {};
  if (type === 'trend') return { role: 'trend-collector', actor: '트렌드 수집 에이전트', tool: 'Google RSS', mode: 'provider' };
  if (type === 'news') {
    const source = config.source || 'all';
    return source === 'trend_news'
      ? { role: 'news-collector', actor: '저장된 트렌드 뉴스', tool: 'trend_news', mode: 'saved' }
      : { role: 'news-collector', actor: '뉴스 수집 에이전트', tool: source === 'google_news' ? 'Google News KR' : '통합 뉴스', mode: 'provider' };
  }
  if (type === 'research') return { role: 'research-aggregator', actor: '리서치 컨텍스트', tool: 'references-store', mode: 'deterministic' };
  if (type === 'script') {
    const agent = config.agent || 'studio';
    if (agent === 'existing') return { role: 'saved-script', actor: '저장된 편집본', tool: 'episode-scenes', mode: 'saved' };
    if (agent === 'studio') return { role: 'studio', actor: 'Studio 규칙 에이전트', tool: 'studio-template', mode: 'deterministic' };
    return { role: agent, actor: `${agent.toUpperCase()} 에이전트`, tool: agent, mode: 'provider' };
  }
  if (type === 'storyboard') return { role: 'studio', actor: '스토리보드 빌더', tool: 'scene-normalizer', mode: 'deterministic' };
  if (type === 'layout') {
    const preset = config.preset || 'top-image-mid-video';
    const narrating = config.enableNarration === true || (preset === 'cinematic-seamless' && config.enableNarration !== false);
    return { role: 'studio', actor: narrating ? '레이아웃 · 내레이션' : '레이아웃 연출', tool: preset, mode: narrating ? 'provider' : 'deterministic' };
  }
  if (type === 'generate') return { role: 'higgsfield', actor: 'Higgsfield · 모델', tool: config.model || 'seedance_2_5', mode: 'provider' };
  if (type === 'render') return { role: 'renderer', actor: 'FFmpeg 렌더', tool: 'ffmpeg', mode: 'deterministic' };
  if (type === 'review') return { role: 'human-reviewer', actor: '사람 검토 게이트', tool: 'human-approval', mode: 'gate' };
  if (type === 'publish') {
    const platform = config.platform || 'youtube';
    const label = platform === 'youtube' ? 'YouTube 게시' : platform === 'tiktok' ? 'TikTok 게시' : platform === 'instagram' ? 'Instagram 게시' : '플랫폼 게시';
    return { role: 'channel-publisher', actor: label, tool: `${platform} · ${config.visibility || 'private'}`, mode: 'provider' };
  }
  return { role: 'unknown', actor: String(type || 'Unknown'), tool: 'unknown', mode: 'deterministic' };
}

function formatDurationMs(record) {
  if (!record) return '';
  let ms = Number.isFinite(record.durationMs) ? record.durationMs : undefined;
  if (ms === undefined && record.startedAt && record.completedAt) {
    const startMs = Date.parse(record.startedAt), endMs = Date.parse(record.completedAt);
    if (Number.isFinite(startMs) && Number.isFinite(endMs)) ms = Math.max(0, endMs - startMs);
  }
  if (!Number.isFinite(ms) || ms < 0) return '';
  return ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`;
}

const HANDOFF_LABELS = { reused: '재사용', transferred: '전달됨', running: '전달 중', failed: '실패', blocked: '차단됨', skipped: '건너뜀', pending: '대기' };
function resolveEdgeHandoff(edge, run) {
  if (!run) return { status: 'pending', label: '연결됨' };
  const serverHandoff = Array.isArray(run.handoffs) ? run.handoffs.find(item => item.edgeId === edge.id) : null;
  let status = serverHandoff?.status;
  if (!status) {
    const nodeRuns = Array.isArray(run.nodeRuns) ? run.nodeRuns : [];
    const sourceRun = nodeRuns.find(item => item.nodeId === edge.source);
    const targetRun = nodeRuns.find(item => item.nodeId === edge.target);
    if (!sourceRun || !targetRun) status = 'pending';
    else {
      const s = sourceRun.status, t = targetRun.status;
      if (s === 'failed') status = 'failed';
      else if (t === 'skipped') status = targetRun.skipReason ? 'skipped' : 'blocked';
      else if (s === 'skipped') status = sourceRun.skipReason ? 'skipped' : 'blocked';
      else if (s === 'cancelled' || t === 'cancelled') status = 'blocked';
      else if (s === 'awaiting_review' || s === 'changes_requested') status = 'blocked';
      else if (s === 'running' || t === 'running') status = 'running';
      else if (sourceRun.reused === true && ['completed', 'reused', 'awaiting_review', 'approved', 'changes_requested', 'queued', 'failed'].includes(t)) status = 'reused';
      else if (['completed', 'reused', 'approved'].includes(s)) status = t === 'queued' ? 'pending' : 'transferred';
      else status = 'pending';
    }
  }
  return { status, label: HANDOFF_LABELS[status] || '대기' };
}
// ---- Tidy layout (pure) -------------------------------------------------------------------
// Fixed origin and gaps keep the result independent of where nodes currently sit (so tidying twice is a no-op).
export const TIDY_ORIGIN = {x:50,y:60};
export const TIDY_GAP = {x:60,y:60};
// A layer taller than this wraps into extra columns so a wide fan-out cannot run off the canvas vertically.
export const TIDY_MAX_ROWS = 24;
const snapToGrid = value => Math.round(value/10)*10;
const compareIds = (a,b) => { const left=String(a),right=String(b); return left<right?-1:left>right?1:0; };

// A new node is a "valid downstream stage" of the selected one when it comes later in the pipeline.
function isDownstreamStage(fromType, toType) {
  return TYPE_ORDER.indexOf(toType) > TYPE_ORDER.indexOf(fromType);
}

// Deterministic layered layout: column = longest path from any root, rows ordered by (barycenter of
// parents, then id) to cut crossings. Pure: returns Map(id -> {x,y}) and never mutates its input.
// O(V+E) for depth/barycenter plus a per-layer sort. Cycles are impossible in a valid graph, but if
// one slips in, the smallest unsettled id is forced into the order and edges into settled nodes are
// ignored, so every node still gets a position instead of the function failing or looping.
export function tidyWorkflowLayout(nodes, edges) {
  const list=Array.isArray(nodes)?nodes:[],links=Array.isArray(edges)?edges:[];
  const ids=[...new Set(list.map(node=>node?.id))].filter(id=>id!==undefined&&id!==null);
  const known=new Set(ids),parents=new Map(ids.map(id=>[id,[]])),children=new Map(ids.map(id=>[id,[]])),pairs=new Set();
  for(const edge of links) {
    if(!edge||edge.source===edge.target||!known.has(edge.source)||!known.has(edge.target))continue;
    const key=`${String(edge.source).length}:${edge.source}->${edge.target}`;
    if(pairs.has(key))continue;
    pairs.add(key);
    children.get(edge.source).push(edge.target);parents.get(edge.target).push(edge.source);
  }
  const sorted=[...ids].sort(compareIds),remaining=new Map(ids.map(id=>[id,parents.get(id).length])),depth=new Map(),settled=new Set(),order=[];
  const queue=[];
  for(const id of sorted)if(remaining.get(id)===0){settled.add(id);queue.push(id);}
  let head=0,cursor=0;
  while(order.length<ids.length) {
    if(head>=queue.length) {
      while(cursor<sorted.length&&settled.has(sorted[cursor]))cursor++;
      if(cursor>=sorted.length)break;
      settled.add(sorted[cursor]);queue.push(sorted[cursor]);
    }
    const id=queue[head++],level=depth.get(id)??0;
    depth.set(id,level);order.push(id);
    for(const child of children.get(id)) {
      if(settled.has(child))continue;
      depth.set(child,Math.max(depth.get(child)??0,level+1));
      remaining.set(child,remaining.get(child)-1);
      if(remaining.get(child)===0){settled.add(child);queue.push(child);}
    }
  }
  const layers=[];
  for(const id of order)(layers[depth.get(id)] ||= []).push(id);
  const rowOf=new Map(),positions=new Map(),stepX=WIDTH+TIDY_GAP.x,stepY=HEIGHT+TIDY_GAP.y;
  let column=0;
  for(const layer of layers.filter(Boolean)) {
    const score=new Map();
    for(const id of layer) {
      const placed=parents.get(id).filter(parent=>rowOf.has(parent));
      score.set(id,placed.length?placed.reduce((sum,parent)=>sum+rowOf.get(parent),0)/placed.length:Infinity);
    }
    layer.sort((a,b)=>{const left=score.get(a),right=score.get(b);return left===right?compareIds(a,b):left<right?-1:1;});
    layer.forEach((id,row)=>{
      rowOf.set(id,row);
      positions.set(id,{x:snapToGrid(TIDY_ORIGIN.x+(column+Math.floor(row/TIDY_MAX_ROWS))*stepX),y:snapToGrid(TIDY_ORIGIN.y+row%TIDY_MAX_ROWS*stepY)});
    });
    column+=Math.max(1,Math.ceil(layer.length/TIDY_MAX_ROWS));
  }
  return positions;
}

export function fitWorkflowCanvas(nodes, width, height) {
  const positioned=Array.isArray(nodes)?nodes.filter(node=>Number.isFinite(node.x)&&Number.isFinite(node.y)):[];
  if (!positioned.length || !Number.isFinite(width) || !Number.isFinite(height) || width<=0 || height<=0) return null;
  if (width<900) return { scale: 1, pan: {x:0,y:0}, layout:'stacked' };
  const left = Math.min(...positioned.map(node => node.x));
  const top = Math.min(...positioned.map(node => node.y));
  const right = Math.max(...positioned.map(node => node.x + WIDTH));
  const bottom = Math.max(...positioned.map(node => node.y + HEIGHT));
  const graphWidth = Math.max(1, right - left), graphHeight = Math.max(1, bottom - top);
  const scale = Math.max(0.0001, Math.min(1.2, (width - 80) / graphWidth, (height - 110) / graphHeight));
  return { scale, pan: { x: (width - graphWidth * scale) / 2 - left * scale, y: (height - 50 - graphHeight * scale) / 2 - top * scale }, layout:'canvas' };
}

export function workflowCanvasHintText(layout) {
  return layout==='stacked' ? '세로 목록을 스크롤 · 더보기(⋯)로 설정·결과 · 입력/출력 버튼으로 연결' : '빈 공간 드래그 · 휠 확대/축소 · 출력 → 입력 연결';
}

export function workflowRunHistoryHtml(result = {}, query = '', { loading = false, error = '' } = {}) {
  const items = Array.isArray(result.items) ? result.items : [];
  const page = Number.isSafeInteger(result.page) && result.page > 0 ? result.page : 1;
  const pageCount = Number.isSafeInteger(result.pageCount) && result.pageCount > 0 ? result.pageCount : 0;
  const total = Number.isSafeInteger(result.total) && result.total >= 0 ? result.total : items.length;
  const firstPage = Math.max(1, Math.min(page - 2, pageCount - 4));
  const pageButtons = Array.from({ length: Math.max(0, Math.min(5, pageCount - firstPage + 1)) }, (_, index) => firstPage + index)
    .map(value => `<button type="button" class="small" data-wf-action="history-page" data-page="${value}" ${value === page ? 'aria-current="page"' : ''}>${value}</button>`).join('');
  const records = items.map(run => {
    const allNodes = Array.isArray(run.nodeRuns) ? run.nodeRuns : [];
    const selectedSet = new Set(Array.isArray(run.selectedStages) ? run.selectedStages : []);
    const hasExplicitSelection = selectedSet.size > 0;
    const touchedNodes = allNodes.filter(node => selectedSet.has(node.nodeId) || node.status === 'failed' || node.reused === true || node.hasRetainedOutput === true || node.retainedOutput !== null && node.retainedOutput !== undefined || !hasExplicitSelection && (node.hasOutput === true || node.error));
    const restCount = allNodes.length - touchedNodes.length;
    const nodes = touchedNodes.map(node => { const provenance=resultProvenance(node); return `<li><span class="wf-status-dot ${escapeHtml(node.status || 'idle')}"></span>${escapeHtml(TYPES[node.type]?.name || node.type || node.nodeId)} · ${escapeHtml(STATUS[node.status] || node.status || '미기록')}${provenance?` · ${escapeHtml(provenance)}`:''}</li>`; }).join('') + (restCount > 0 ? `<li class="hint">나머지 ${restCount}개 노드는 이번 실행에서 변경 없음</li>` : '');
    const title = run.episodeTitle || run.episodeId || '에피소드 미상';
    return `<details class="wf-history-record" data-run-id="${escapeHtml(run.id)}"><summary><span class="badge ${run.status === 'awaiting_review' ? 'lime' : ''}">${escapeHtml(STATUS[run.status] || run.status || '미기록')}</span><strong>${escapeHtml(title)}</strong><span class="hint">${escapeHtml(run.workflowName || run.workflowId || '워크플로우 미상')} · ${stamp(run.createdAt)}</span></summary><div class="wf-history-record-body"><dl class="wf-history-facts"><div><dt>실행 ID</dt><dd><code>${escapeHtml(run.id)}</code></dd></div><div><dt>워크플로우</dt><dd>${escapeHtml(run.workflowName || '이름 미상')} · ${escapeHtml(run.workflowId || 'ID 미상')} · v${escapeHtml(run.workflowVersion ?? '—')}</dd></div><div><dt>에피소드</dt><dd>${escapeHtml(title)} · ${escapeHtml(run.episodeId || 'ID 미상')} · v${escapeHtml(run.episodeVersion ?? '—')}</dd></div></dl><ul class="wf-history-node-status">${nodes || '<li class="hint">기록된 노드 상태가 없습니다.</li>'}</ul><div class="wf-history-detail" data-run-detail="${escapeHtml(run.id)}"><span class="hint">기록을 열면 저장된 실행 스냅샷을 불러옵니다.</span></div></div></details>`;
  }).join('');
  return `<div class="wf-run-history-content"><form class="wf-run-history-search" data-run-history-search><label>실행 기록 검색<input type="search" name="q" maxlength="200" value="${escapeHtml(query)}" placeholder="실행 ID, 워크플로우, 에피소드, 상태"></label><button class="small" type="submit" ${loading ? 'disabled' : ''}>검색</button><button class="small quiet" type="button" data-wf-action="refresh-run-history" ${loading ? 'disabled' : ''}>초기화·새로고침</button></form>${error ? `<p class="wf-review-warning" role="alert">${escapeHtml(error)}</p>` : ''}<p class="hint" role="status" aria-live="polite">${loading ? '실행 기록을 불러오는 중…' : query ? `검색 결과 ${total}개` : `실행 기록 ${total}개`}${!loading && pageCount ? ` · ${page}/${pageCount} 페이지` : ''}</p><div class="wf-history-records">${records || (!loading ? `<p class="hint">${query ? '검색 결과가 없습니다.' : '실행 기록이 없습니다.'}</p>` : '')}</div><nav class="wf-history-pagination" aria-label="실행 기록 페이지 이동"><button type="button" class="small" data-wf-action="history-page" data-page="${Math.max(1, page - 1)}" ${loading || page <= 1 ? 'disabled' : ''}>이전</button>${pageButtons}<button type="button" class="small" data-wf-action="history-page" data-page="${Math.min(pageCount || 1, page + 1)}" ${loading || pageCount === 0 || page >= pageCount ? 'disabled' : ''}>다음</button></nav></div>`;
}

export function createWorkflowEditor({api,toast=()=>{},getEpisodes=()=>[],getEpisode,hasEpisodeChanges,beforeRun,onRunUpdated,onOpenSceneEditor,canMutate=()=>true,mutationBlockReason=()=>''}) {
  let workflows = [];
  let workflow = null;
  let saved = null;
  let selected = null;
  let episodeId = null;
  let runs = [];
  let runHistory = { items: [], total: 0, page: 1, pageSize: 20, pageCount: 0 };
  let runHistoryQuery = '';
  let runHistoryLoaded = false;
  let runHistoryLoading = false;
  let runHistoryError = '';
  let runHistoryRequest = 0;
  let selectedRunId = null;
  let recentRunsExpanded = false;
  let loaded = false;
  let dirty = false;
  let revision = 0;
  let pending = false;
  let saving = false;
  let inspectorTab = 'settings';
  let versions = [];
  let compareVersion = null;
  let restoreVersion = null;
  let historyVersionsExpanded = false;
  let generationConsent = false;
  let generationConsentSnapshot = null;
  let generationEstimate = null;
  let generationEstimateKey = '';
  let generationEstimateError = '';
  let generationEstimateLoading = false;
  let generationEstimateRequest = 0;
  let generationEstimateAcknowledged = false;
  let generationTargetSceneId = null;
  let generationTargetEpisode = null;
  let pendingPlan = null;
  let pendingExecution = null;
  let runAllDialog = null;
  let publishReadinessRequest = 0;
  let publishReadinessResult = null;
  let models = [];
  const modelSchemas = new Map();
  let generationStatus = null;
  let generationError = '';
  let generationLoad = 0;
  let generationTimer = null;
  const generationJobs = new Map();
  const generationJobErrors = new Map();
  let drafts = createDraftHistory(40);
  const graphStashes=new Map(),projectSelections=new Map();
  let project=null,contextEpoch=0,confirmDialogEpoch=0,loadRequest=0,localDraftId=null;
  let rollupPreview = null;
  let disclosure={containsSyntheticMedia:null,rationale:''};
  const projectKey=()=>project?JSON.stringify([project.episodeId,project.channelId]):'unbound';
  const owns=item=>Boolean(project?.episodeId && project?.channelId && item?.episodeId===project.episodeId && item?.channelId===project.channelId);
  const editable=()=>!project || owns(workflow);
  const stashKey=()=>workflow?.id || localDraftId;
  const mutationReason=()=>mutationBlockReason() || (!canMutate()?'로그인이 필요하거나 변경할 수 없는 상태입니다.':!editable()?'공용 템플릿은 미리보기입니다. 프로젝트용 복사본을 먼저 만드세요.':running()?'프로젝트 실행이 진행 중입니다. 완료하거나 취소한 뒤 그래프를 수정·저장하세요.':'');
  const mutatingActions=new Set(['new','preset-full-pipeline','discard','save','add-node','delete-node','delete-edge','layout','quick-add','duplicate-node','blueprint-apply','undo','redo','run','run-all','run-all-keep','run-all-refresh','run-node','toggle-skip','stage-start','resume-stage','quote-generation','prepare-generation-source','confirm-generation-run','confirm-restore','restore-node','review-approve','review-changes','apply-generation-job','recover-generation-job']);
  function stashGraph() {
    const key=stashKey();if(!workflow||!key)return;
    graphStashes.set(key,{workflow:copy(workflow),saved:copy(saved),selected,dirty,revision,drafts,selectedRunId,runs:copy(runs),versions:copy(versions),compareVersion,inspectorTab,scale,pan:copy(pan),autoFit,needsFit,disclosure:copy(disclosure),generationTargetSceneId,viewMode});
    projectSelections.set(projectKey(),key);
  }
  function selectGraph(next,key=next?.id) {
    contextMenu?.close();
    contextEpoch++;pollEpoch++;clearTimeout(timer);clearTimeout(generationTimer);generationTimer=null;generationLoad++;connecting=null;drag=null;
    traceRequest++;traceRunId=null;traceEvents=[];traceLoading=false;traceError='';traceExpanded=false;
    rollupPreview=null;
    generationConsent=false;generationConsentSnapshot=null;pendingPlan=null;pendingExecution=null;runAllDialog=null;
    // A modal opened for the previous project must not outlive it with stale decision data --
    // #wf-stage-dialog too: paint() re-shows any dialog still open-by-id across the repaint
    // this causes, and stageInfo() keys publishReadinessResult by nodeId alone, so an OPEN
    // publish-readiness dialog would otherwise silently keep showing the PREVIOUS project's
    // cached answer for a same-named node (template copies share node ids verbatim) instead of
    // either closing or re-checking. Closing it here reuses the existing close listener's own
    // publishReadinessRequest++/publishReadinessResult=null reset -- no separate reset needed.
    $('#wf-run-all-dialog')?.close();$('#wf-confirm-dialog')?.close();$('#wf-stage-dialog')?.close();$('#wf-add-node-dialog')?.close();$('#wf-blueprint-dialog')?.close();resetAuthoring();
    generationTargetEpisode=null;generationTargetSceneId=null;invalidateGenerationEstimate();
    const stashed=key?graphStashes.get(key):null;
    localDraftId=next&&!next.id?(key || `draft-${newId()}`):null;
    if(stashed) {
      workflow=copy(stashed.workflow);saved=copy(stashed.saved);selected=stashed.selected;dirty=stashed.dirty;revision=stashed.revision;drafts=stashed.drafts;
      selectedRunId=stashed.selectedRunId;runs=copy(stashed.runs);versions=copy(stashed.versions);compareVersion=stashed.compareVersion;inspectorTab=stashed.inspectorTab;
      scale=stashed.scale;pan=copy(stashed.pan);autoFit=stashed.autoFit;needsFit=stashed.needsFit;disclosure=copy(stashed.disclosure);generationTargetSceneId=stashed.generationTargetSceneId;
      viewMode=stashed.viewMode || 'canvas';
    } else {
      workflow=copy(next);saved=copy(next?.id?next:null);selected=next?.nodes?.[0]?.id || null;dirty=Boolean(next&&!next.id);revision=0;drafts=createDraftHistory(40);resetDrafts();
      runs=[];versions=[];compareVersion=null;selectedRunId=null;inspectorTab='settings';needsFit=true;autoFit=true;scale=1;pan={x:0,y:0};disclosure={containsSyntheticMedia:null,rationale:''};
      viewMode='canvas';
    }
    recentRunsExpanded=false;historyVersionsExpanded=false;
    reviewSignature='';
  }
  function chooseProjectGraph() {
    const remembered=projectSelections.get(projectKey()),stashed=graphStashes.get(remembered);
    if(stashed && (!project || owns(stashed.workflow) || !stashed.workflow.episodeId)) {selectGraph(stashed.workflow,remembered);return;}
    const rememberedSaved=workflows.find(item=>item.id===remembered&&(!project||owns(item)||(!item.episodeId&&!item.channelId)));
    if(rememberedSaved){selectGraph(rememberedSaved);return;}
    const owned=workflows.filter(owns);
    if(owned.length===1)selectGraph(owned[0]);
    else if(!project)selectGraph(workflows[0] || null);
    else selectGraph(null);
  }
  function bindProject({episodeId:nextEpisodeId=null,channelId:nextChannelId=null}={}) {
    if(project?.episodeId===nextEpisodeId&&project?.channelId===nextChannelId)return getContext();
    stashGraph();project={episodeId:nextEpisodeId,channelId:nextChannelId};episodeId=nextEpisodeId;chooseProjectGraph();
    runHistoryRequest++;runHistory={items:[],total:0,page:1,pageSize:20,pageCount:0};runHistoryQuery='';runHistoryLoaded=false;runHistoryLoading=false;runHistoryError='';
    if(loaded) {
      const epoch=pollEpoch,context=contextEpoch,targetId=workflow?.id,targetEpisodeId=episodeId;
      const current=()=>epoch===pollEpoch && context===contextEpoch && workflow?.id===targetId && episodeId===targetEpisodeId && host?.isConnected;
      Promise.all([loadRuns(),loadVersions()]).then(()=>{if(current())paint();}).catch(error=>{if(current())toast(error.message,true);});
      paint();
    }
    return getContext();
  }
  function reviewContext(run=activeRun()) {
    if(!run || (project && (!owns(workflow)||run.episodeId!==episodeId)))return {reviewNodeId:null,renderNodeId:null};
    const graph=run.workflowSnapshot || workflow,nodes=graph?.nodes || [],edges=graph?.edges || [];
    let reviews=[];
    const node=nodes.find(item=>item.id===selected);
    if(node?.type==='review')reviews=[node];
    else if(node?.type==='publish')reviews=upstreamBoundary(nodes,edges,node.id,'review');
    else if(node?.type==='render')reviews=nodes.filter(item=>item.type==='review'&&upstreamBoundary(nodes,edges,item.id,'render').length===1&&upstreamBoundary(nodes,edges,item.id,'render')[0].id===node.id);
    else reviews=nodes.filter(item=>item.type==='review');
    if(reviews.length!==1)return {reviewNodeId:null,renderNodeId:null};
    const renders=upstreamBoundary(nodes,edges,reviews[0].id,'render');
    return {reviewNodeId:reviews[0].id,renderNodeId:renders.length===1?renders[0].id:null};
  }
  function contextRun(owned) {
    const run=owned?activeRun():null;
    return run?.episodeId===episodeId&&run?.workflowId===workflow?.id?run:null;
  }
  function getContext() {
    const owned=owns(workflow),validRun=contextRun(owned);
    return {workflowId:owned?workflow.id || null:null,workflowVersion:owned?workflow.version || null:null,episodeId:project?.episodeId || episodeId || null,channelId:project?.channelId || null,selectedNodeId:owned?selected:null,hasActiveRun:owned&&running(),runId:validRun?.id || null,...reviewContext(validRun),...(owned?{workflow:copy(workflow)}:{}),...(validRun?{run:copy(validRun)}:{})};
  }
  function getActivity() {
    const owned=owns(workflow),validRun=contextRun(owned);
    return {episodeId:project?.episodeId || episodeId || null,hasActiveRun:owned&&running(),run:validRun?{episodeId:validRun.episodeId,status:validRun.status}:null};
  }
  const DEFAULT_GENERATION_MODEL = 'seedance_2_5';
  function generationConfig(sceneIndex = 0, model = '') {
    return {model: model || models[0]?.id || DEFAULT_GENERATION_MODEL, prompt:'', params:{}, sceneIndex:Math.max(0, Number(sceneIndex) || 0)};
  }
  let host = null;
  let mountController = null;
  let contextMenu = null;
  let infoTooltips = null;
  let overlayNodeId = null;
  let overlayAction = null;
  let overlayScope = null;
  let connectionNodeId = null;
  let deleteNodeId = null;
  let minimapRaf = 0;
  let overlayTrigger = null;
  let connecting = null;
  let drag = null;
  let scale = 1;
  let pan = {x:0,y:0};
  let needsFit = true;
  let autoFit = true;
  let canvasObserver = null;
  let observedCanvas = null;
  let resizeRaf = 0;
  let timer = null;
  let viewMode = 'canvas';
  let activeSection = '#workflow-canvas';
  let scrollSpyRaf = 0;
  let suppressPortClick = false;
  let traceRunId = null;
  let traceEvents = [];
  let traceLoading = false;
  let traceError = '';
  let traceRequest = 0;
  let traceExpanded = false;
  let pollEpoch = 0;
  const reviewNotes = new Map();
  let reviewSignature = '';
  let palette = paletteIdle();
  let blueprint = blueprintIdle();
  let blueprintForm = blueprintFormIdle();
  let blueprintRequest = 0;
  let blueprintAbort = null;
  let authoringStatus = '';
  let authoringTimer = null;
  const $ = selector => host?.querySelector(selector);
  const post = (path,data={}) => api(path,{method:'POST',body:JSON.stringify(data)});
  const activeRun = () => runs.find(run=>run.id===selectedRunId) || runs[0];
  const running = () => runs.some(run=>LIVE.has(run.status));
  const selectedNode = () => workflow?.nodes.find(node=>node.id===selected) || (inspectorTab==='results' ? activeRun()?.workflowSnapshot?.nodes.find(node=>node.id===selected) : null);
  const draftContent=()=>workflow?{name:workflow.name,nodes:workflow.nodes,edges:workflow.edges}:null;
  const nodeName=node=>node?.label || TYPES[node?.type]?.name || node?.type || '노드';
  const selectedVersion=()=>versions.find(item=>item.version===compareVersion) || versions[0];
  function changed(group=null) { drafts.record(draftContent(),group);dirty=JSON.stringify(draftContent())!==JSON.stringify(saved?{name:saved.name,nodes:saved.nodes,edges:saved.edges}:null);revision++;invalidateGenerationEstimate();updateSummary();refreshReview(); }
  function resetDrafts() {drafts.reset(draftContent());}
  function undoDraft(redo=false) {if(mutationReason() || saving || pending)return;const value=redo?drafts.redo():drafts.undo();if(!value)return;workflow={...workflow,...value};selected=workflow.nodes.some(node=>node.id===selected)?selected:workflow.nodes[0]?.id;dirty=JSON.stringify(draftContent())!==JSON.stringify(saved?{name:saved.name,nodes:saved.nodes,edges:saved.edges}:null);revision++;invalidateGenerationEstimate();paint();focusNode(selected);}
  async function loadVersions() {
    if (!workflow?.id) {versions=[];compareVersion=null;return;}
    const target=workflow.id,epoch=contextEpoch,result=await api(`/api/workflows/${target}/history`);
    if (workflow?.id!==target || epoch!==contextEpoch) return;
    versions=Array.isArray(result)?result:result.history || [];
    if (!versions.some(item=>item.version===compareVersion)) compareVersion=versions[0]?.version || null;
  }

  async function load(force=false) {
    if (loaded && !force) return;
    stashGraph();
    const request=++loadRequest;
    const result = await api('/api/workflows');
    if(request!==loadRequest)return;
    workflows = Array.isArray(result) ? result : result.workflows || [];
    loaded = true;
    stashGraph();
    if(force)for(const [key,value] of graphStashes)if(!value.dirty&&value.workflow.id)graphStashes.delete(key);
    chooseProjectGraph();
    await Promise.all([loadRuns(),loadVersions()]);
  }

  async function loadRuns() {
    const epoch=pollEpoch;
    if (!workflow?.id) { runs=[]; return; }
    const targetId = workflow.id;
    const result = await api(`/api/workflows/${targetId}/runs`);
    if (epoch!==pollEpoch || (host && !host.isConnected) || workflow?.id !== targetId) return;
    const latest = (Array.isArray(result) ? result : result.runs || []).filter(run=>run.workflowId===targetId && (!project || (owns(workflow)&&run.episodeId===episodeId)));
    const wasLive = running();
    runs = latest.sort((a,b)=>String(b.createdAt).localeCompare(String(a.createdAt)));
    if (!selectedRunId || !runs.some(run=>run.id===selectedRunId)) selectedRunId = runs[0]?.id;
    if (wasLive && !running()) await onRunUpdated?.();
    if (epoch!==pollEpoch || (host && !host.isConnected) || workflow?.id !== targetId) return;
    const jobId=activeRun()?.nodeRuns?.find(node=>node.nodeId===selected)?.output?.generationJobId;
    if(jobId && inspectorTab==='results') await loadGenerationJob(jobId);
    schedulePoll(epoch);
  }

  function renderRunHistory() {
    const container = $('#wf-run-history-content');
    if (!container) return;
    container.innerHTML = runHistoryLoaded || runHistoryLoading || runHistoryError
      ? workflowRunHistoryHtml(runHistory, runHistoryQuery, { loading: runHistoryLoading, error: runHistoryError })
      : '<p class="hint">열면 저장된 실행 기록을 불러옵니다.</p>';
  }

  async function loadRunHistory({ page = 1, query = runHistoryQuery } = {}) {
    const requestId = ++runHistoryRequest;
    runHistoryLoading = true;
    runHistoryError = '';
    runHistoryQuery = query;
    renderRunHistory();
    try {
      const params = new URLSearchParams({ page: String(page), limit: '20' });
      if (query) params.set('q', query);
      if (project?.channelId) params.set('channelId', project.channelId);
      if (project?.episodeId) params.set('episodeId', project.episodeId);
      const result = await api(`/api/workflow-runs?${params}`);
      if (requestId !== runHistoryRequest || (host && !host.isConnected)) return;
      runHistory = result;
      runHistoryQuery = query;
      runHistoryLoaded = true;
    } catch (error) {
      if (requestId !== runHistoryRequest || (host && !host.isConnected)) return;
      runHistoryError = error.message;
    } finally {
      if (requestId === runHistoryRequest) {
        runHistoryLoading = false;
        renderRunHistory();
      }
    }
  }

  async function loadRunHistoryDetail(record) {
    if (!record || record.dataset.detailLoaded === 'true' || record.dataset.detailLoading === 'true') return;
    const id = record.dataset.runId, panel = record.querySelector('[data-run-detail]');
    if (!id || !panel) return;
    record.dataset.detailLoading = 'true';
    panel.innerHTML = '<span class="hint">저장된 실행 스냅샷을 불러오는 중…</span>';
    try {
      const scope = new URLSearchParams();
      if (project?.channelId) scope.set('channelId', project.channelId);
      if (project?.episodeId) scope.set('episodeId', project.episodeId);
      const run = await api(`/api/workflow-runs/${encodeURIComponent(id)}${scope.size ? `?${scope}` : ''}`);
      if (!record.isConnected) return;
      const snapshotNodes = run.workflowSnapshot?.nodes || [];
      const allNodeRuns = Array.isArray(run.nodeRuns) ? run.nodeRuns : [];
      const selectedSet = new Set(Array.isArray(run.selectedStages) ? run.selectedStages : []);
      const hasExplicitSelection = selectedSet.size > 0;
      const touchedNodes = allNodeRuns.filter(item => selectedSet.has(item.nodeId) || item.status === 'failed' || item.skipReason === 'user' || item.reused === true || item.retainedOutput !== null && item.retainedOutput !== undefined || !hasExplicitSelection && (item.output !== undefined || item.retainedOutput !== undefined || item.error));
      const restCount = allNodeRuns.length - touchedNodes.length;
      const nodeRows = touchedNodes.map(item => {
        const snapshot = snapshotNodes.find(node => node.id === item.nodeId);
        const name = escapeHtml(snapshot?.label || TYPES[item.type]?.name || item.type || item.nodeId);
        const provenance = resultProvenance(item);
        const errorText = historyErrorText(item.error);
        const output = effectiveOutput(run, item);
        const facts = diffNodeOutputs(item.type, null, output).changes.slice(0, 5);
        const factsRows = facts.map(fact => `<li><span>${escapeHtml(fact.label)}</span><strong>${escapeHtml(displayValue(fact.after))}</strong></li>`).join('');
        return `<div class="wf-history-stage"><p class="wf-result-summary"><strong>${name}</strong> <span class="badge">${escapeHtml(STATUS[item.status] || item.status || '미기록')}</span>${provenance ? ` <span class="hint">${escapeHtml(provenance)}</span>` : ''}</p>${errorText ? `<p class="wf-review-warning" role="alert">${escapeHtml(errorText)}</p>` : ''}${facts.length ? `<ul data-testid="node-result-facts">${factsRows}</ul>` : ''}${output!==undefined?`<div data-testid="node-result-content">${factsHtml(output)}</div>`:''}${nodeLogsHtml(item)}<details class="history-advanced" data-testid="node-result-raw"><summary>고급 · 입력 / 출력 원본</summary><pre class="history-snapshot">${escapeHtml(JSON.stringify({status:item.status,error:item.error,logs:item.logs??item.log,reusedFrom:item.reusedFrom,retainedFrom:item.retainedFrom,staleFrom:item.staleFrom,config:snapshot?.config,output:item.output,retainedOutput:item.retainedOutput},null,2))}</pre></details></div>`;
      }).join('');
      const nodeDetails = nodeRows + (restCount > 0 ? `<p class="hint">나머지 ${restCount}개 노드는 이번 실행에서 변경 없음</p>` : '');
      panel.innerHTML = `<dl class="wf-history-facts"><div><dt>시작</dt><dd>${escapeHtml(stamp(run.createdAt))}</dd></div><div><dt>마지막 갱신</dt><dd>${escapeHtml(stamp(run.updatedAt))}</dd></div><div><dt>실행 상태</dt><dd>${escapeHtml(STATUS[run.status] || run.status || '미기록')}</dd></div></dl>${run.error ? `<p class="wf-review-warning" role="alert">${escapeHtml(run.error)}</p>` : ''}<h4>노드별 실행 기록</h4>${nodeDetails || '<p class="hint">노드 실행 기록이 없습니다.</p>'}<details class="history-advanced"><summary>실행 당시 워크플로우·에피소드 스냅샷</summary><p>${escapeHtml(run.workflowSnapshot?.name || '워크플로우 이름 없음')} · ${escapeHtml(run.episodeSnapshot?.title || '에피소드 제목 없음')}</p><p class="hint">워크플로우 v${escapeHtml(run.workflowVersion ?? '—')} · 에피소드 v${escapeHtml(run.episodeVersion ?? '—')}</p></details>`;
      record.dataset.detailLoaded = 'true';
    } catch (error) {
      if (!record.isConnected) return;
      panel.innerHTML = `<p class="wf-review-warning" role="alert">기록 상세를 불러오지 못했습니다: ${escapeHtml(error.message)}</p><button type="button" class="small" data-wf-action="refresh-run-detail" data-id="${escapeHtml(id)}">다시 시도</button>`;
    } finally {
      if (record.isConnected) delete record.dataset.detailLoading;
    }
  }

  function schedulePoll(epoch=pollEpoch) {
    clearTimeout(timer);
    if (epoch!==pollEpoch || (host && !host.isConnected) || !running()) return;
    timer=setTimeout(async()=>{
      if (epoch!==pollEpoch || (host && !host.isConnected)) return;
      try { await loadRuns(); updateExecution(); }
      catch (error) { if (epoch!==pollEpoch || (host && !host.isConnected)) return; toast(`워크플로우 상태 갱신 실패: ${error.message}`,true); schedulePoll(epoch); }
    },2200);
  }


  async function save() {
    if (!workflow) throw new Error('워크플로우를 먼저 만드세요.');
    if(mutationReason())throw new Error(mutationReason());
    if (!dirty && workflow.id) return workflow;
    if (saving) throw new Error('워크플로우를 저장 중입니다. 잠시 후 다시 시도해 주세요.');
    const errors = workflowErrors(workflow);
    if (errors.length) throw new Error(errors.join(' '));
    const startRevision = revision,epoch=contextEpoch,targetId=workflow.id,targetKey=stashKey();
    const snapshot=copy(workflow);
    saving=true;updateSummary();
    try {
    const body = {name:snapshot.name.trim(),nodes:snapshot.nodes,edges:snapshot.edges,...(snapshot.id ? {expectedVersion:snapshot.version} : project?{episodeId:project.episodeId,channelId:project.channelId}:{})};
    const result = await api(targetId ? `/api/workflows/${targetId}` : '/api/workflows',{method:targetId ? 'PUT' : 'POST',body:JSON.stringify(body)});
    const index = workflows.findIndex(item=>item.id===result.id);
    if (index>=0) workflows[index]=copy(result); else workflows.unshift(copy(result));
    if(epoch!==contextEpoch || stashKey()!==targetKey) {
      const stashed=graphStashes.get(targetKey);
      if(stashed && stashed.revision===startRevision){stashed.workflow=copy(result);stashed.saved=copy(result);stashed.dirty=false;stashed.drafts.reset({name:result.name,nodes:result.nodes,edges:result.edges});}
      return result;
    }
    saved = copy(result);
    if (revision !== startRevision) { workflow.id=result.id; workflow.version=result.version; throw new Error('저장 중 추가한 편집을 보존했습니다. 다시 저장해 주세요.'); }
    workflow=copy(result);
    dirty=false;
    resetDrafts();
    if(targetKey!==result.id)graphStashes.delete(targetKey);
    stashGraph();
    await loadVersions();
    updateSummary();
    return result;
    } finally {saving=false;updateSummary();}
  }


  function runHistorySectionHtml() {
    const title = project?.episodeId ? '프로젝트 실행 이력' : project?.channelId ? '채널 실행 이력' : '전체 실행 이력';
    const scope = project?.episodeId ? '현재 에피소드 기록만 표시' : project?.channelId ? '현재 채널 기록만 표시' : '검색 · 페이지 이동 · 실행 추적';
    return `<details id="wf-run-history" class="panel section-spacer wf-collapsible"><summary class="wf-collapsible-summary"><h2>${title}</h2><span class="hint">${scope}</span></summary><div class="panel-body" id="wf-run-history-content">${runHistoryLoaded ? workflowRunHistoryHtml(runHistory, runHistoryQuery, { loading: runHistoryLoading, error: runHistoryError }) : '<p class="hint">열면 저장된 실행 기록을 불러옵니다.</p>'}</div></details>`;
  }

  function shell() {
    const episodes = getEpisodes().filter(item=>!project || item.channelId===project.channelId);
    const choices=workflows.filter(item=>!project || owns(item) || (!item.episodeId&&!item.channelId));
    const preview=Boolean(project&&!owns(workflow));
    const navLink = (href, label, extra = '') => {
      const active = activeSection === href || (href === '#workflow-canvas' && activeSection === '#wf-agent-flow');
      return `<a href="${href}" data-wf-section class="${active ? 'is-active' : ''}" ${active ? 'aria-current="location"' : ''}>${label}${extra}</a>`;
    };
    return `<div class="page-heading"><div><span class="eyebrow">FLOW EDITOR / 제작 설계</span><h1>콘텐츠를 만드는, 나만의 순서.</h1><p>단계를 연결하고 선택한 에피소드의 제작 흐름을 설계하세요.</p></div><div class="row"><button data-wf-action="new">＋ 새 워크플로우</button><button data-wf-action="preset-full-pipeline" title="뉴스 검색·레이아웃 연출·Higgsfield 생성·플랫폼 업로드까지 포함한 전체 파이프라인 초안">＋ 전체 파이프라인 구성</button><button data-wf-action="create-project-copy" ${!project?.episodeId || !project?.channelId || !workflow?.id || workflow?.episodeId || workflow?.channelId?'disabled':''}>프로젝트용 복사본 만들기</button><button data-wf-action="save" ${!workflow || preview?'disabled':''}>워크플로우 저장</button><button class="primary" data-wf-action="run" ${!workflow || preview || !episodeId || running()?'disabled':''}>워크플로우 실행</button></div></div>
    ${workflow ? `<nav class="wf-section-nav" aria-label="워크플로우 작업 탐색">${navLink('#workflow-canvas', '설계', ` <span>${workflow.nodes.length} 단계</span>`)}${navLink('#wf-run-history', '실행 히스토리')}${navLink('#wf-workflow-history', '버전 기록')}${navLink('#wf-review', '결과 검토')}<span class="wf-design-note">저장 후 다음 실행부터 적용 · 자동 게시 없음</span></nav>` : ''}
    <section class="panel wf-toolbar"><label>저장된 워크플로우<select id="wf-select" aria-label="워크플로우 선택"><option value="">${workflow&&!workflow.id?'저장되지 않은 새 워크플로우':'선택하세요'}</option>${choices.map(item=>`<option value="${escapeHtml(item.id)}" ${item.id===workflow?.id?'selected':''}>${escapeHtml(item.name)}${item.episodeId?' · 프로젝트':' · 템플릿 미리보기'}</option>`).join('')}</select></label><label>실행 대상 에피소드<select id="wf-episode" aria-label="워크플로우 실행 에피소드" ${project?'disabled':''}><option value="">에피소드를 선택하세요</option>${episodes.map(item=>`<option value="${escapeHtml(item.id)}" ${item.id===episodeId?'selected':''}>${escapeHtml(item.title)}</option>`).join('')}</select></label><div class="wf-save-state"><span id="wf-save-status" class="hint" role="status" aria-live="polite"></span><div class="row"><button class="small" data-wf-action="undo" title="Ctrl/⌘ Z">↶ 실행 취소</button><button class="small" data-wf-action="redo" title="Ctrl/⌘ Shift Z">↷ 다시 실행</button><button class="small" data-wf-action="reload">새로고침</button><button class="small" data-wf-action="discard">변경 되돌리기</button></div></div></section>
    ${!workflow ? '<div class="panel empty"><div class="empty-mark">⌘</div><h2>실행 가능한 제작 흐름을 만드세요</h2><p>새 워크플로우에서 노드를 연결하고<br>에피소드를 선택해 실제 작업을 실행하세요.</p></div>' : `<div class="wf-layout"><section class="panel wf-graph-panel"><div class="panel-header"><div class="row"><span class="eyebrow">WORKFLOW CANVAS</span><span class="badge">${workflow.nodes.length} NODES</span></div><div class="wf-view-switch" role="group" aria-label="워크플로우 보기 전환"><button type="button" class="small${viewMode==='canvas'?' is-active':''}" data-wf-action="set-view-mode" data-view-mode="canvas" aria-pressed="${viewMode==='canvas'}">노드 캔버스</button><button type="button" class="small${viewMode==='flow'?' is-active':''}" data-wf-action="set-view-mode" data-view-mode="flow" aria-pressed="${viewMode==='flow'}">에이전트 플로우</button></div><div class="row"><button class="small" data-wf-action="open-add-node" aria-haspopup="dialog">＋ 노드 추가</button><button class="small wf-ai-open" data-wf-action="open-blueprint" aria-haspopup="dialog">AI 구성</button><button class="small" data-wf-action="open-workflow-settings">워크플로 설정</button></div></div><div id="workflow-canvas" class="wf-canvas" tabindex="0" ${viewMode==='flow'?'hidden':''} aria-label="워크플로우 캔버스. 노드 제목을 드래그해 이동하고 출력과 입력을 순서대로 선택해 연결하세요."><div id="wf-world" class="wf-world"><svg id="wf-edges" class="wf-edges" aria-hidden="true"></svg><div id="wf-nodes">${nodesHtml()}</div></div><div class="wf-canvas-hint" id="wf-connect-hint">빈 공간 드래그 · 휠 확대/축소 · 출력 → 입력 연결</div><div class="wf-zoom"><button class="icon-btn" data-wf-action="zoom-out" aria-label="축소">−</button><span id="wf-zoom-value">100%</span><button class="icon-btn" data-wf-action="zoom-in" aria-label="확대">+</button><button class="small" data-wf-action="fit">전체 보기</button><button class="small wf-tidy" data-wf-action="layout">노드 정리</button></div></div><div id="wf-agent-flow" class="wf-agent-flow" tabindex="-1" ${viewMode==='flow'?'':'hidden'}>${viewMode==='flow'?agentFlowHtml():''}</div><div id="wf-validation" class="wf-validation" role="status"></div><div id="wf-authoring-status" class="wf-authoring-status" role="status" aria-live="polite">${escapeHtml(authoringStatus)}</div></section></div><details id="wf-workflow-history" class="panel section-spacer wf-collapsible"><summary class="wf-collapsible-summary"><h2>워크플로우 버전 기록</h2></summary><div class="panel-body"><button class="small" data-wf-action="refresh-history">↻ 기록 새로고침</button><div id="wf-history">${historyHtml()}</div></div></details><details id="wf-current-runs" class="panel section-spacer wf-collapsible" open><summary class="wf-collapsible-summary"><h2>현재 워크플로우 최근 실행</h2><span class="hint">최신 상태·최대 10건 · 변경된 노드만 표시</span></summary><div class="panel-body"><button class="small" data-wf-action="refresh-runs">↻ 실행 상태 확인</button><div id="wf-recent-runs">${runsHtml()}</div></div></details><div id="wf-review" tabindex="-1">${reviewHtml() || '<p class="source-note">검토할 렌더 결과가 아직 없습니다. 실행 결과를 확인한 뒤 사람이 검토하며, 외부 채널에는 자동 게시하지 않습니다.</p>'}</div>${dialogsHtml()}`}${workflow || project ? runHistorySectionHtml() : ''}`;
  }

  function nodeControl(nodeId,actionName='node-menu') {
    return host?.querySelector(`.wf-node [data-wf-action="${actionName}"][data-id="${CSS.escape(nodeId || '')}"]`);
  }
  function flowControl(nodeId,actionName='node-tools') {
    return host?.querySelector(`.wf-flow-step[data-flow-node-id="${CSS.escape(nodeId || '')}"] [data-wf-action="${actionName}"]`);
  }
  function focusNode(nodeId=selected) {
    if (viewMode === 'flow') {
      (flowControl(nodeId,'node-tools') || $('#wf-agent-flow'))?.focus({preventScroll:true});
      return;
    }
    (nodeControl(nodeId,'select-node') || $('#workflow-canvas'))?.focus({preventScroll:true});
  }
  function rememberOverlay(trigger,nodeId=trigger?.dataset?.id) {
    overlayTrigger=trigger;overlayNodeId=workflow?.nodes.some(node=>node.id===nodeId)?nodeId:null;overlayAction=trigger?.dataset?.wfAction || null;
    overlayScope=trigger?.closest?.('#wf-focused-node')?'panel':trigger?.closest?.('.wf-node')?'card':trigger?.closest?.('#wf-agent-flow')?'flow':null;
  }
  function restoreOverlayFocus(dialog) {
    const trigger=overlayTrigger,nodeId=overlayNodeId,focused=document.activeElement;
    // Native close is queued: a newer menu, modal, or user-selected control owns
    // its focus already and must not be displaced by this older dialog.
    if(focused?.isConnected && focused!==document.body && focused!==trigger && !dialog.contains(focused)) {
      if(!host?.querySelector('dialog.wf-overlay[open]')){overlayTrigger=null;overlayNodeId=null;overlayAction=null;overlayScope=null;}
      return;
    }
    overlayTrigger=null;overlayNodeId=null;overlayAction=null;overlayScope=null;
    if(trigger?.isConnected)trigger.focus({preventScroll:true});else focusNode(nodeId || selected);
  }
  // Re-finds overlayTrigger's replacement after ANY DOM swap that may have orphaned it -- not
  // just paint()'s own host.innerHTML=shell(), but also updateSummary()'s independent
  // #wf-history innerHTML replacement (which runs again, standalone, from action()'s shared
  // try/finally after an action like restore-workflow has already called paint()+showModal()).
  // A no-op whenever overlayTrigger is already connected, so calling it repeatedly is safe.
  function reresolveOverlayTrigger() {
    if (!overlayTrigger || overlayTrigger.isConnected || !host) return;
    const stale=overlayTrigger,openDialogs=[...host.querySelectorAll('dialog[open]')].map(dialog=>dialog.id),target=openDialogs.includes('wf-tools-dialog')?'open-tools':openDialogs.includes('wf-results-dialog')?'open-results':openDialogs.includes('wf-stage-dialog')?'open-stage-overlay':null;
    overlayTrigger=(overlayScope==='card'&&overlayNodeId?nodeControl(overlayNodeId,overlayAction):null) || (overlayScope==='flow'&&overlayNodeId?flowControl(overlayNodeId,overlayAction):null) || (overlayScope==='panel'&&overlayAction?$(`#wf-focused-node [data-wf-action="${overlayAction}"]`):null) || (overlayNodeId?(viewMode==='flow'?flowControl(overlayNodeId):nodeControl(overlayNodeId)):null) || (target?host.querySelector(`[data-wf-action="${target}"]`):null) || (stale.id?$(`#${CSS.escape(stale.id)}`):null) || (stale.dataset?.wfAction?[...host.querySelectorAll(`[data-wf-action="${CSS.escape(stale.dataset.wfAction)}"]${stale.dataset.id?`[data-id="${CSS.escape(stale.dataset.id)}"]`:''}`)].find(item=>!item.closest('dialog')) || null:null);
  }
  function syncMutationControls() {
    const reason=mutationReason();
    host?.querySelectorAll('#wf-name,[data-workflow-name],[data-wf-field],[data-wf-config],[data-wf-param],[data-wf-coordinate],[data-wf-flow-field],[data-wf-flow-config],[data-wf-flow-param],#wf-connect-form button[type="submit"],#wf-connect-dialog-form button[type="submit"],[data-wf-action]').forEach(control=>{
      if(control.dataset.wfAction && !mutatingActions.has(control.dataset.wfAction))return;
      if(control.dataset.wfManaged)return;
      if(reason && !control.disabled){control.disabled=true;control.dataset.wfMutationDisabled='true';}
      else if(!reason && control.dataset.wfMutationDisabled==='true'){control.disabled=false;delete control.dataset.wfMutationDisabled;}
    });
    const target=workflow?.nodes.find(node=>node.id===deleteNodeId),label=$('#wf-delete-node-name'),confirm=$('#wf-delete-node-dialog [data-wf-action="delete-node"]');
    if(label && deleteNodeId)label.textContent=target?nodeName(target):'더 이상 존재하지 않는 노드';
    if(confirm)confirm.disabled=Boolean(reason) || !target || workflow.nodes.length<=1;
    refreshAuthoringControls();
  }
  function isNodeSkipped(nodeId) {
    return Array.isArray(workflow?.skippedNodes) && workflow.skippedNodes.includes(nodeId);
  }
  // Convenience wrapper for callers that just want "this node's live card state" (e.g. results/history
  // rendering) without re-deriving the active-run record lookup themselves.
  function nodeCardState(node) {
    return nodeRunState(activeRun()?.nodeRuns?.find(item=>item.nodeId===node.id), isNodeSkipped(node.id));
  }
  // Auto-save-before-run (beforeRun+save()) would throw on graph validation errors; surface that
  // up front as a short disabled reason instead of letting run-node fail after the click.
  function cannotImplicitSave() {
    return Boolean(workflow) && (!workflow.id || dirty) && workflowErrors(workflow).length>0;
  }
  // Menu items are one line (contract 2.2): collapse mutationReason()'s long sentences to <=24 chars.
  function shortReason(reason) {
    if (!reason) return '';
    if (reason.includes('로그인')) return '로그인 필요';
    if (reason.includes('템플릿')) return '템플릿 미리보기';
    if (reason.includes('진행 중') || reason.includes('실행 중')) return '실행 중';
    if (reason.includes('보관')) return '보관된 프로젝트';
    return [...reason].length>24 ? `${[...reason].slice(0,23).join('')}…` : reason;
  }
  function openContextMenu({nodeId=null,anchor,x,y}={}) {
    if(!contextMenu || !workflow)return;
    const node=nodeId?workflow.nodes.find(item=>item.id===nodeId):null;
    if(nodeId&&!node)return;
    if(node)selectNode(node.id);
    const reason=mutationReason() || (saving || pending?'현재 작업이 끝난 뒤 다시 시도하세요.':''),locked=Boolean(reason);
    const item=(id,label,description,disabled=false,destructive=false)=>({id,label,description,disabled,destructive});
    const addNodeItem=item('open-add-node','노드 추가…',locked?shortReason(reason):workflow.nodes.length>=128?'128개 한도':'',locked || workflow.nodes.length>=128);
    const saveItem=item('save','그래프 저장',locked?shortReason(reason):(!dirty&&Boolean(workflow.id))?'변경 없음':'',locked || (!dirty&&Boolean(workflow.id)));
    const items=node?[
      item('run-node','실행',isNodeSkipped(node.id)?'건너뜀 해제 필요':locked?shortReason(reason):cannotImplicitSave()?'저장 필요':'',isNodeSkipped(node.id) || locked || cannotImplicitSave()),
      item('toggle-skip',isNodeSkipped(node.id)?'건너뛰기 해제':'건너뛰기',locked?shortReason(reason):'',locked),
      item('node-tools',locked?'노드 설정 보기':'노드 설정 편집',''),
      addNodeItem,
      item('duplicate-node','복제',locked?shortReason(reason):workflow.nodes.length>=128?'128개 한도':'Ctrl/⌘ D',locked || workflow.nodes.length>=128),
      item('confirm-delete-node','노드 제거…',locked?shortReason(reason):workflow.nodes.length<=1?'최소 1개 필요':'Delete',locked || workflow.nodes.length<=1,true),
    ]:[
      addNodeItem,
      item('run-all','전체 실행',locked?shortReason(reason):!episodeId?'에피소드 선택 필요':cannotImplicitSave()?'저장 필요':'',locked || !episodeId || cannotImplicitSave()),
      saveItem,
    ];
    const opener=anchor || (node?nodeControl(node.id):$('#workflow-canvas'));
    contextMenu.open({anchor:opener,x,y,title:node?`${nodeCardName(node)} · ${nodeSummary(node)}`:'프로젝트 캔버스',items,context:{nodeId:node?.id || null,key:stashKey(),epoch:contextEpoch,opener,point:Number.isFinite(x)&&Number.isFinite(y)?canvasPoint(x,y):null}});
  }
  async function contextAction(id,context) {
    if(!host?.isConnected || context.epoch!==contextEpoch || context.key!==stashKey())return;
    if(context.nodeId && !workflow.nodes.some(node=>node.id===context.nodeId))throw new Error('선택한 노드를 찾을 수 없습니다.');
    if(context.nodeId)selectNode(context.nodeId);
    await action(context.nodeId?nodeControl(context.nodeId):(context.opener?.isConnected?context.opener:$('#workflow-canvas')),id,{point:context.point || null});
  }

  function nodeCardOrdinal(node) {
    const name=nodeName(node), peers=workflow?.nodes.filter(item=>nodeName(item)===name) || [];
    return peers.length>1 ? `${peers.findIndex(item=>item.id===node.id)+1}/${peers.length}` : '';
  }
  function nodeCardName(node) {
    const ordinal=nodeCardOrdinal(node);
    return ordinal ? `${nodeName(node)} · ${ordinal}` : nodeName(node);
  }
  function nodeHandoffSummary(node, run) {
    const incomingEdges = workflow?.edges?.filter(edge => edge.target === node.id) || [];
    if (!incomingEdges.length) return '시작 단계 · 선행 입력 없음';
    return incomingEdges.map(edge => {
      const source = workflow.nodes.find(item => item.id === edge.source);
      const handoff = resolveEdgeHandoff(edge, run);
      return `${nodeName(source)} (${handoff.label})`;
    }).join(' · ');
  }
  function nodesHtml() {
    const run = activeRun();
    const order = graphOrder(workflow.nodes, workflow.edges);
    const orderIndex = new Map(order.map((id, i) => [id, i]));
    return workflow.nodes.map((node,index)=>{
      const type=TYPES[node.type] || {name:node.type,icon:'?',summary:'알 수 없는 단계',color:'#999999'};
      const ordinal=nodeCardOrdinal(node), displayName=nodeCardName(node);
      const instanceLabel=ordinal ? `${node.type==='generate'?'생성':'단계'} ${ordinal}` : '';
      const record=run?.nodeRuns?.find(item=>item.nodeId===node.id);
      const incoming=workflow.edges.filter(edge=>edge.target===node.id).map(edge=>nodeName(workflow.nodes.find(item=>item.id===edge.source))).filter(Boolean);
      const outgoing=workflow.edges.filter(edge=>edge.source===node.id).map(edge=>nodeName(workflow.nodes.find(item=>item.id===edge.target))).filter(Boolean);
      const mobileLinks=`입력: ${incoming.join(', ') || '없음'} · 출력: ${outgoing.join(', ') || '없음'}`;
      const handoffSummary=nodeHandoffSummary(node, run);
      const actor=describeFlowActor(node);
      const duration=formatDurationMs(record);
      const description=`${type.summary} · ${displayName} · ${nodeSummary(node)} · ${mobileLinks}`;
      const cardState=nodeRunState(record,isNodeSkipped(node.id));
      const topoIndex=orderIndex.get(node.id) ?? index;
      return `<article class="wf-node ${selected===node.id?'selected':''} ${cardState.state==='skipped'?'is-skipped':''}" data-node-id="${escapeHtml(node.id)}" data-node-state="${cardState.state}" data-tooltip="${escapeHtml(description)}" style="left:${Number(node.x)||0}px;top:${Number(node.y)||0}px;--node-color:${type.color};--wf-order:${topoIndex}"><button type="button" class="wf-node-menu" data-wf-action="node-menu" data-id="${escapeHtml(node.id)}" data-tooltip="${escapeHtml(description)} · 설정·결과·연결·제거 메뉴" aria-haspopup="menu" aria-label="${escapeHtml(displayName)} 더보기">⋯</button><button type="button" class="wf-node-header" data-wf-action="select-node" data-id="${escapeHtml(node.id)}" aria-label="${escapeHtml(displayName)} 선택 및 이동" data-tooltip="${escapeHtml(description)} · 우클릭 또는 Shift+F10으로 메뉴 · 드래그·방향키로 위치 이동"><span class="wf-stage-index">${String(index+1).padStart(2,'0')}</span><span class="wf-node-icon" aria-hidden="true">${type.icon}</span><span class="wf-node-label">${escapeHtml(nodeName(node))}</span><span class="wf-grip" aria-hidden="true">⠿</span></button><div class="wf-node-content"><div class="wf-node-meta"><span class="badge wf-state-badge wf-node-status ${record?.status || 'idle'}" data-testid="wf-node-badge" data-status-node="${escapeHtml(node.id)}">${cardState.label}</span>${instanceLabel?`<span class="wf-node-instance">${escapeHtml(instanceLabel)}</span>`:''}<button type="button" class="small wf-node-settings" data-wf-action="node-tools" data-id="${escapeHtml(node.id)}" aria-label="${escapeHtml(displayName)} 설정 열기">설정</button></div><p>${escapeHtml(nodeSummary(node))}</p><div class="wf-node-actor-row"><span class="wf-node-actor">${escapeHtml(actor.actor)}</span>${duration?`<span class="wf-node-duration">${escapeHtml(duration)}</span>`:''}</div><small class="wf-mobile-links">${escapeHtml(mobileLinks)}</small><small class="wf-mobile-handoff" data-handoff-node="${escapeHtml(node.id)}">${escapeHtml(handoffSummary)}</small></div><button type="button" class="wf-port input" data-wf-action="input" data-id="${escapeHtml(node.id)}" aria-label="${escapeHtml(displayName)} 입력 연결" data-tooltip="이 노드로 들어올 출발 노드를 선택합니다. ${escapeHtml(mobileLinks)}"><span></span>입력</button><button type="button" class="wf-port output" data-wf-action="output" data-id="${escapeHtml(node.id)}" aria-label="${escapeHtml(displayName)} 출력 연결" data-tooltip="이 노드의 출력을 받을 노드를 선택합니다. ${escapeHtml(mobileLinks)}">출력<span></span></button></article>`;
    }).join('');
  }

  function syncStackedNodeOrder(layoutName) {
    const container = $('#wf-nodes');
    if (!container || !workflow?.nodes?.length) return;
    const elements = [...container.querySelectorAll(':scope > .wf-node')];
    if (elements.length <= 1) return;
    const byId = new Map(elements.map(el => [el.dataset.nodeId, el]));
    let desiredIds;
    if (layoutName === 'stacked') {
      const ordered = graphOrder(workflow.nodes, workflow.edges);
      const seen = new Set(ordered);
      desiredIds = [...ordered, ...workflow.nodes.map(n => n.id).filter(id => !seen.has(id))];
    } else {
      desiredIds = workflow.nodes.map(n => n.id);
    }
    const currentIds = elements.map(el => el.dataset.nodeId);
    if (currentIds.length === desiredIds.length && currentIds.every((id, idx) => id === desiredIds[idx])) return;
    const focused = container.contains(document.activeElement) ? document.activeElement : null;
    for (const id of desiredIds) {
      const el = byId.get(id);
      if (el) container.appendChild(el);
    }
    if (focused && focused !== document.activeElement && focused.isConnected) focused.focus({ preventScroll: true });
  }

  function flowStepQuickControlsHtml(node) {
    const config = node.config || {};
    const idAttr = `data-node-id="${escapeHtml(node.id)}"`;
    const labelInput = `<label class="wf-flow-field"><span>단계 이름</span><input ${idAttr} data-wf-flow-field="label" maxlength="80" value="${escapeHtml(node.label || '')}" placeholder="${escapeHtml(TYPES[node.type]?.name || node.type)}"></label>`;
    if (node.type === 'script') {
      const agents = [['existing','저장된 편집본 사용'],['studio','Studio · 규칙 기반'],['agy','AGY · 외부 연결'],['codex','CODEX · 외부 연결'],['jeo','JEO · 외부 연결'],['jeopi','JEOPI · 외부 연결'],['hermes','HERMES · 외부 연결']];
      return `<div class="wf-flow-controls">${labelInput}<label class="wf-flow-field"><span>실행 에이전트</span><select ${idAttr} data-wf-flow-config="agent">${agents.map(([val, text]) => `<option value="${val}" ${(config.agent || 'studio') === val ? 'selected' : ''}>${text}</option>`).join('')}</select></label><label class="wf-flow-field wf-flow-field-wide"><span>제작 지시문</span><textarea ${idAttr} data-wf-flow-config="prompt" maxlength="12000" rows="2" placeholder="대상 시청자, 톤, 장면 구성 지시">${escapeHtml(config.prompt || '')}</textarea></label></div>`;
    }
    if (node.type === 'news') {
      return `<div class="wf-flow-controls">${labelInput}<label class="wf-flow-field"><span>뉴스 검색어</span><input ${idAttr} data-wf-flow-config="query" maxlength="200" value="${escapeHtml(config.query || '')}" placeholder="예: AI 반도체, 금리 인하"></label><label class="wf-flow-field"><span>최대 기사 수</span><input ${idAttr} type="number" min="1" max="20" step="1" data-wf-flow-config="maxArticles" value="${config.maxArticles ?? 5}"></label></div>`;
    }
    if (node.type === 'layout') {
      const presets = [['top-image-mid-video','상단 이미지 + 중단 영상·자막 (Premiere 2단)'],['cinematic-seamless','풀스크린 시네마틱 영상 + 자막 (Seamless)'],['premiere-3tier','상단 HTML 배너 + 이미지 + 영상·자막 (3단)'],['split','상하 분할 기본'],['custom','사용자 지정 슬롯 유지']];
      return `<div class="wf-flow-controls">${labelInput}<label class="wf-flow-field wf-flow-field-wide"><span>레이아웃 프리셋</span><select ${idAttr} data-wf-flow-config="preset">${presets.map(([val, text]) => `<option value="${val}" ${(config.preset || 'top-image-mid-video') === val ? 'selected' : ''}>${text}</option>`).join('')}</select></label></div>`;
    }
    if (node.type === 'generate') {
      const selectedEpisode = liveEpisode(episodeId) || (generationTargetEpisode?.id === episodeId ? generationTargetEpisode : null);
      const configuredIndex = Math.max(0, Number(config.sceneIndex) || 0);
      const selectedScene = config.sceneId ? selectedEpisode?.scenes?.find(item => item.id === config.sceneId) : selectedEpisode?.scenes?.[configuredIndex];
      const selectedSceneIndex = selectedEpisode?.scenes?.findIndex(item => item.id === selectedScene?.id);
      const displaySceneIndex = Number.isInteger(selectedSceneIndex) && selectedSceneIndex >= 0 ? selectedSceneIndex : configuredIndex;
      const availableModels = models.some(model => model.id === config.model) ? models : [{ id: config.model || DEFAULT_GENERATION_MODEL, name: `${config.model || DEFAULT_GENERATION_MODEL} · 목록 확인 필요` }, ...models];
      return `<div class="wf-flow-controls">${labelInput}<label class="wf-flow-field"><span>생성 모델</span><select ${idAttr} data-wf-flow-config="model">${availableModels.map(model => `<option value="${escapeHtml(model.id)}" ${model.id === (config.model || DEFAULT_GENERATION_MODEL) ? 'selected' : ''}>${escapeHtml(model.name || model.id)}</option>`).join('')}</select></label><label class="wf-flow-field"><span>대상 장면 번호</span><input ${idAttr} type="number" min="1" max="60" step="1" data-wf-flow-config="sceneIndex" value="${displaySceneIndex + 1}"></label><label class="wf-flow-field wf-flow-field-wide"><span>생성 지시문</span><textarea ${idAttr} data-wf-flow-config="prompt" maxlength="4000" rows="2" placeholder="비워두면 장면 연출 프롬프트 또는 주제를 사용합니다.">${escapeHtml(config.prompt || '')}</textarea></label></div>`;
    }
    if (node.type === 'review') {
      return `<div class="wf-flow-controls">${labelInput}<label class="wf-flow-field wf-flow-field-wide"><span>검토 지침</span><textarea ${idAttr} data-wf-flow-config="instructions" maxlength="2000" rows="2" placeholder="자막, 연출, 사실 확인 등 검토 항목">${escapeHtml(config.instructions || '')}</textarea></label></div>`;
    }
    if (node.type === 'publish') {
      const platforms = [['youtube','YouTube Studio'],['tiktok','TikTok Studio'],['instagram','Instagram'],['other','기타 플랫폼']];
      const visibilities = [['private','비공개 (검토용)'],['unlisted','일부 공개'],['public','공개']];
      return `<div class="wf-flow-controls">${labelInput}<label class="wf-flow-field"><span>대상 플랫폼</span><select ${idAttr} data-wf-flow-config="platform">${platforms.map(([val, text]) => `<option value="${val}" ${(config.platform || 'youtube') === val ? 'selected' : ''}>${text}</option>`).join('')}</select></label><label class="wf-flow-field"><span>공개 설정</span><select ${idAttr} data-wf-flow-config="visibility">${visibilities.map(([val, text]) => `<option value="${val}" ${(config.visibility || 'private') === val ? 'selected' : ''}>${text}</option>`).join('')}</select></label></div>`;
    }
    if (node.type === 'trend') {
      return `<div class="wf-flow-controls">${labelInput}<label class="wf-flow-field"><span>검색 키워드</span><input ${idAttr} data-wf-flow-config="query" maxlength="200" value="${escapeHtml(config.query || '')}" placeholder="비워두면 전체 수집 결과"></label></div>`;
    }
    if (node.type === 'research') {
      return `<div class="wf-flow-controls">${labelInput}<label class="wf-flow-field"><span>참고 자료 수</span><input ${idAttr} type="number" min="1" max="50" step="1" data-wf-flow-config="limit" value="${config.limit ?? ''}" placeholder="전체 자료"></label></div>`;
    }
    return `<div class="wf-flow-controls">${labelInput}<label class="wf-flow-field"><span>작업 메모</span><input ${idAttr} data-wf-flow-field="notes" maxlength="2000" value="${escapeHtml(node.notes || '')}" placeholder="이 단계의 의도와 수정할 점"></label></div>`;
  }

  function flowStepOutputSummaryHtml(node, record) {
    const provenance = resultProvenance(record);
    const errorText = historyErrorText(record?.error);
    const output = record?.output || record?.retainedOutput;
    const items = [];
    if (provenance) items.push(provenance);
    if (output && typeof output === 'object') {
      if (Array.isArray(output.trends)) items.push(`키워드 ${output.trends.length}개`);
      if (Array.isArray(output.articles)) items.push(`기사 ${output.articles.length}건`);
      if (Array.isArray(output.references)) items.push(`참고 자료 ${output.references.length}개`);
      if (Number.isFinite(output.sceneCount)) items.push(`장면 ${output.sceneCount}개`);
      else if (Array.isArray(output.scenes)) items.push(`장면 ${output.scenes.length}개`);
      if (Number.isFinite(output.slotCount)) items.push(`슬롯 ${output.slotCount}개`);
      const url = output.outputUrl || output.exportUrl || output.job?.outputUrl;
      if (typeof url === 'string' && url) items.push(`파일: ${url}`);
      if (output.message && !items.length) items.push(output.message);
    }
    const gateHtml = (node.type === 'review' || node.type === 'publish')
      ? `<div class="wf-flow-gate"><span class="badge">${node.type === 'review' ? (record?.status === 'approved' ? '승인 게이트 통과' : record?.status === 'changes_requested' ? '수정 요청됨' : record?.status === 'awaiting_review' ? '사람 검토 대기' : '검토 게이트') : (output?.status === 'staged' ? '게시 후보 스테이징됨' : '승인 후 게시')}</span><a class="small wf-flow-jump" href="#wf-review" data-wf-section>검토 섹션 이동</a>${node.type === 'publish' ? `<button type="button" class="small" data-wf-action="open-stage-overlay" data-id="${escapeHtml(node.id)}">준비 상태 확인</button>` : ''}</div>`
      : '';
    const summaryText = items.length ? items.join(' · ') : '아직 실행 출력이 없습니다.';
    return `<div class="wf-flow-output">${errorText ? `<p class="wf-flow-error" role="alert">${escapeHtml(errorText)}</p>` : ''}<p class="wf-flow-provenance">${escapeHtml(summaryText)}</p>${gateHtml}</div>`;
  }

  function flowTraceHtml() {
    const run = activeRun();
    if (!run) return '<p class="hint">실행을 시작하면 단계별 에이전트 실행 추적이 이곳에 표시됩니다.</p>';
    if (traceLoading && !traceEvents.length) return '<p class="hint">실행 추적 이벤트를 불러오는 중…</p>';
    if (traceError) return `<p class="wf-review-warning" role="alert">${escapeHtml(traceError)}</p>`;
    if (!traceEvents.length) return '<p class="hint">기록된 단계 실행 이벤트가 아직 없습니다.</p>';
    return `<ol class="wf-trace-list">${traceEvents.map(ev => {
      const node = workflow?.nodes?.find(item => item.id === ev.nodeId);
      const label = formatFlowEventLabel(ev.type);
      const actor = ev.executionMeta?.label || ev.executionMeta?.tool || '';
      const duration = Number.isFinite(ev.durationMs) ? (ev.durationMs < 1000 ? `${Math.round(ev.durationMs)}ms` : `${(ev.durationMs / 1000).toFixed(1)}s`) : '';
      return `<li class="wf-trace-item"><span class="wf-trace-time">${escapeHtml(stamp(ev.createdAt))}</span><span class="badge">${escapeHtml(label)}</span>${node || ev.nodeId ? `<strong>${escapeHtml(node ? nodeCardName(node) : ev.nodeId)}</strong>` : ''}${actor ? `<span class="hint">${escapeHtml(actor)}</span>` : ''}${duration ? `<span class="wf-flow-duration">${escapeHtml(duration)}</span>` : ''}${ev.error ? `<span class="wf-flow-error">${escapeHtml(historyErrorText(ev.error))}</span>` : ''}</li>`;
    }).join('')}</ol>`;
  }

  function renderFlowTrace() {
    const body = $('#wf-agent-trace-body');
    if (body) body.innerHTML = flowTraceHtml();
    const count = $('#wf-agent-trace-count');
    const run = activeRun();
    if (count) count.textContent = run ? `실행 ${run.id} · ${traceEvents.length}건` : '실행 기록 없음';
  }

  async function loadRunTrace(runId = activeRun()?.id) {
    if (!runId) {
      traceRequest++;
      traceRunId = null;
      traceEvents = [];
      traceLoading = false;
      traceError = '';
      renderFlowTrace();
      return;
    }
    const request = ++traceRequest, epoch = contextEpoch, targetWorkflowId = workflow?.id;
    traceRunId = runId;
    traceLoading = true;
    traceError = '';
    renderFlowTrace();
    try {
      const scope = new URLSearchParams();
      if (project?.channelId) scope.set('channelId', project.channelId);
      if (project?.episodeId) scope.set('episodeId', project.episodeId);
      const result = await api(`/api/workflow-runs/${encodeURIComponent(runId)}/events${scope.size ? `?${scope}` : ''}`);
      if (request !== traceRequest || epoch !== contextEpoch || workflow?.id !== targetWorkflowId || activeRun()?.id !== runId || !host?.isConnected) return;
      traceEvents = Array.isArray(result?.events) ? result.events : [];
      traceLoading = false;
      renderFlowTrace();
    } catch (error) {
      if (request !== traceRequest || epoch !== contextEpoch || workflow?.id !== targetWorkflowId || activeRun()?.id !== runId || !host?.isConnected) return;
      traceError = error?.message || '실행 추적을 불러오지 못했습니다.';
      traceLoading = false;
      renderFlowTrace();
    }
  }

  function agentFlowHtml() {
    if (!workflow?.nodes?.length) return '<p class="hint">표시할 노드가 없습니다.</p>';
    const run = activeRun();
    const waves = computeExecutionWaves(workflow.nodes, workflow.edges);
    const modeLabel = { provider: '외부·제공자', deterministic: '규칙·로컬', gate: '사람 게이트', saved: '저장본' };
    let stepCounter = 0;
    const waveBar = `<div class="wf-flow-waves-bar" aria-label="실행 단계 흐름">${waves.map((wave, idx) => `${idx > 0 ? '<span class="wf-flow-wave-arrow" aria-hidden="true">→</span>' : ''}<span class="wf-flow-wave-pill">${escapeHtml(wave.label)} <small>${wave.nodes.length}</small></span>`).join('')}</div>`;
    const wavesHtml = waves.map(wave => {
      const cards = wave.nodes.map(node => {
        stepCounter++;
        const type = TYPES[node.type] || { name: node.type, icon: '?', summary: '알 수 없는 단계', color: 'var(--accent)' };
        const displayName = nodeCardName(node);
        const record = run?.nodeRuns?.find(item => item.nodeId === node.id);
        const skipped = isNodeSkipped(node.id);
        const cardState = nodeRunState(record, skipped);
        const duration = formatDurationMs(record);
        const actor = describeFlowActor(node);
        const incomingEdges = workflow.edges.filter(edge => edge.target === node.id);
        const chipsHtml = incomingEdges.map(edge => {
          const sourceNode = workflow.nodes.find(item => item.id === edge.source);
          const handoff = resolveEdgeHandoff(edge, run);
          return `<span class="wf-flow-chip is-${escapeHtml(handoff.status)}" data-edge-id="${escapeHtml(edge.id)}"><span class="wf-flow-chip-name">${escapeHtml(sourceNode ? nodeCardName(sourceNode) : edge.source)}</span><span class="wf-flow-chip-state">${escapeHtml(handoff.label)}</span><button type="button" class="wf-flow-chip-remove" data-wf-action="delete-edge" data-id="${escapeHtml(edge.id)}" aria-label="${escapeHtml(sourceNode ? nodeName(sourceNode) : edge.source)} → ${escapeHtml(nodeName(node))} 연결 제거">×</button></span>`;
        }).join('');
        const skipDisabled = !workflow.id || dirty || !owns(workflow);
        return `<article class="wf-flow-step ${selected === node.id ? 'selected' : ''} ${cardState.state === 'skipped' ? 'is-skipped' : ''}" data-flow-node-id="${escapeHtml(node.id)}" data-node-state="${cardState.state}" style="--node-color:${type.color}">
          <header class="wf-flow-step-header">
            <div class="wf-flow-step-title-group">
              <span class="wf-flow-step-index">${String(stepCounter).padStart(2, '0')}</span>
              <span class="wf-flow-type-dot" aria-hidden="true"></span>
              <h3 class="wf-flow-step-title">${escapeHtml(displayName)}</h3>
            </div>
            <div class="wf-flow-step-badges">
              <span class="badge wf-flow-status ${record?.status || 'idle'}" data-flow-status-node="${escapeHtml(node.id)}">${escapeHtml(cardState.label)}</span>
              ${duration ? `<span class="wf-flow-duration" data-flow-duration-node="${escapeHtml(node.id)}">${escapeHtml(duration)}</span>` : ''}
              <button type="button" class="small quiet wf-flow-skip" data-wf-action="toggle-skip" data-id="${escapeHtml(node.id)}" aria-pressed="${skipped}" ${skipDisabled ? 'disabled data-wf-managed="flow-skip" title="저장한 뒤 건너뛰기를 설정할 수 있습니다."' : ''}>${skipped ? '건너뛰기 해제' : '건너뛰기'}</button>
            </div>
          </header>
          <div class="wf-flow-actor-row">
            <span class="wf-flow-actor-badge">${escapeHtml(actor.actor)}</span>
            <span class="wf-flow-tool-badge">${escapeHtml(actor.tool)}</span>
            <span class="wf-flow-mode-badge">${escapeHtml(modeLabel[actor.mode] || actor.mode)}</span>
          </div>
          <div class="wf-flow-handoff-row">
            <span class="wf-flow-section-label">입력 연결</span>
            <div class="wf-flow-chips">${chipsHtml || '<span class="hint">선행 연결 없음</span>'}<button type="button" class="small quiet wf-flow-connect-btn" data-wf-action="input" data-id="${escapeHtml(node.id)}">＋ 입력 연결</button></div>
          </div>
          ${flowStepQuickControlsHtml(node)}
          ${flowStepOutputSummaryHtml(node, record)}
          <footer class="wf-flow-step-actions">
            <button type="button" class="small" data-wf-action="run-node" data-id="${escapeHtml(node.id)}" ${skipped || running() ? 'disabled' : ''}>이 단계 실행</button>
            <button type="button" class="small" data-wf-action="splice-after" data-id="${escapeHtml(node.id)}" aria-haspopup="dialog">뒤에 단계 추가</button>
            <button type="button" class="small" data-wf-action="node-tools" data-id="${escapeHtml(node.id)}" aria-haspopup="dialog">설정·결과</button>
            <button type="button" class="small quiet" data-wf-action="node-results" data-id="${escapeHtml(node.id)}" aria-haspopup="dialog">기록 상세</button>
          </footer>
        </article>`;
      }).join('');
      return `<section class="wf-flow-wave" data-wave="${wave.index + 1}"><header class="wf-flow-wave-header"><span class="wf-flow-wave-badge">${escapeHtml(wave.label)}</span><span class="hint">${wave.nodes.length}개 단계</span></header><div class="wf-flow-wave-grid">${cards}</div></section>`;
    }).join('');
    return `${waveBar}<div class="wf-flow-waves">${wavesHtml}</div><details class="wf-agent-trace" data-testid="wf-agent-trace" ${traceExpanded ? 'open' : ''}><summary><span>에이전트 실행 추적</span><span id="wf-agent-trace-count" class="hint">${run ? `실행 ${escapeHtml(run.id)} · ${traceEvents.length}건` : '실행 기록 없음'}</span></summary><div id="wf-agent-trace-body" class="wf-agent-trace-body">${flowTraceHtml()}</div></details>`;
  }

  function updateFlowStatusBadges(container, run = activeRun()) {
    container.querySelectorAll('[data-flow-status-node]').forEach(el => {
      const nodeId = el.dataset.flowStatusNode;
      const record = run?.nodeRuns?.find(item => item.nodeId === nodeId);
      const cardState = nodeRunState(record, isNodeSkipped(nodeId));
      if (el.textContent !== cardState.label) el.textContent = cardState.label;
      const nextClass = `badge wf-flow-status ${record?.status || 'idle'}`;
      if (el.className !== nextClass) el.className = nextClass;
      const step = el.closest('.wf-flow-step');
      if (step) {
        if (step.dataset.nodeState !== cardState.state) step.dataset.nodeState = cardState.state;
        step.classList.toggle('is-skipped', cardState.state === 'skipped');
        const badges = step.querySelector('.wf-flow-step-badges');
        const duration = formatDurationMs(record);
        let durationEl = badges?.querySelector('[data-flow-duration-node]');
        if (duration && badges) {
          if (!durationEl) {
            durationEl = document.createElement('span');
            durationEl.className = 'wf-flow-duration';
            durationEl.dataset.flowDurationNode = nodeId;
            el.after(durationEl);
          }
          if (durationEl.textContent !== duration) durationEl.textContent = duration;
        } else if (durationEl) durationEl.remove();
      }
    });
  }
  function refreshFlowView() {
    if (viewMode !== 'flow') return;
    const container = $('#wf-agent-flow');
    if (!container) return;
    const focused = document.activeElement;
    const inFlow = focused && container.contains(focused);
    if (inFlow && focused.matches('input, textarea, select')) {
      updateFlowStatusBadges(container);
      syncMutationControls();
      return;
    }
    const focusInfo = inFlow ? {
      nodeId: focused.dataset?.nodeId || focused.closest?.('.wf-flow-step')?.dataset?.flowNodeId || '',
      field: focused.dataset?.wfFlowField || '',
      config: focused.dataset?.wfFlowConfig || '',
      param: focused.dataset?.wfFlowParam || '',
      action: focused.dataset?.wfAction || '',
      start: typeof focused.selectionStart === 'number' ? focused.selectionStart : null,
      end: typeof focused.selectionEnd === 'number' ? focused.selectionEnd : null,
    } : null;
    container.innerHTML = agentFlowHtml();
    syncMutationControls();
    if (focusInfo && !focused?.isConnected) {
      const step = focusInfo.nodeId ? container.querySelector(`.wf-flow-step[data-flow-node-id="${CSS.escape(focusInfo.nodeId)}"]`) : container;
      const selector = focusInfo.field ? `[data-wf-flow-field="${CSS.escape(focusInfo.field)}"]`
        : focusInfo.config ? `[data-wf-flow-config="${CSS.escape(focusInfo.config)}"]`
        : focusInfo.param ? `[data-wf-flow-param="${CSS.escape(focusInfo.param)}"]`
        : focusInfo.action ? `[data-wf-action="${CSS.escape(focusInfo.action)}"]`
        : null;
      const replacement = selector ? step?.querySelector(selector) : null;
      if (replacement) {
        replacement.focus({ preventScroll: true });
        if (typeof focusInfo.start === 'number' && replacement.setSelectionRange && !['number', 'checkbox'].includes(replacement.type)) {
          replacement.setSelectionRange(focusInfo.start, focusInfo.end);
        }
      }
    }
  }
  function minimapHtml() {
    return workflow.nodes.map(node=>`<button type="button" class="wf-minimap-node ${selected===node.id?'selected':''}" data-wf-action="minimap-select" data-id="${escapeHtml(node.id)}" aria-label="미니맵에서 ${escapeHtml(nodeCardName(node))} 선택"><span></span></button>`).join('');
  }
  function drawMinimap() {
    if (minimapRaf || !host?.isConnected) return;
    minimapRaf=requestAnimationFrame(()=>{
      minimapRaf=0;
      const map=$('#wf-minimap'), viewport=$('#wf-minimap-viewport'), canvas=$('#workflow-canvas');
      if (!map || !viewport || !canvas || !workflow?.nodes.length) return;
      const canvasWidth=canvas.clientWidth,canvasHeight=canvas.clientHeight;
      const left=Math.min(...workflow.nodes.map(node=>Number(node.x)||0)), top=Math.min(...workflow.nodes.map(node=>Number(node.y)||0));
      const right=Math.max(...workflow.nodes.map(node=>(Number(node.x)||0)+WIDTH)), bottom=Math.max(...workflow.nodes.map(node=>(Number(node.y)||0)+HEIGHT));
      const worldWidth=Math.max(1,right-left+80), worldHeight=Math.max(1,bottom-top+80);
      workflow.nodes.forEach(node=>{
        const element=map.querySelector(`[data-node-id="${CSS.escape(node.id)}"]`); const mini=map.querySelector(`.wf-minimap-node[data-id="${CSS.escape(node.id)}"]`);
        if (mini) { mini.style.left=`${((node.x-left+40)/worldWidth)*100}%`; mini.style.top=`${((node.y-top+40)/worldHeight)*100}%`; mini.classList.toggle('selected',selected===node.id); }
      });
      const viewX=-pan.x/scale,viewY=-pan.y/scale,viewW=canvasWidth/scale,viewH=canvasHeight/scale;
      viewport.style.left=`${((viewX-left+40)/worldWidth)*100}%`; viewport.style.top=`${((viewY-top+40)/worldHeight)*100}%`;
      viewport.style.width=`${Math.max(3,(viewW/worldWidth)*100)}%`; viewport.style.height=`${Math.max(3,(viewH/worldHeight)*100)}%`;
    });
  }

  function nodeSummary(node) {
    if (node.type==='script') return `${node.config?.agent || 'studio'} · ${node.config?.prompt?'사용자 지시문':'에피소드 소재 사용'}`;
    if (node.type==='news') return `${node.config?.query || node.config?.keywords || '트렌드·주제 뉴스 검색'} · 최대 ${node.config?.maxArticles || 5}건`;
    if (node.type==='layout') return `${node.config?.preset === 'premiere-3tier' ? '프리미어 3단 뉴스·오버레이' : '상단 이미지 + 중단 영상·자막'}`;
    if (node.type==='generate') return `${node.config?.model || '모델 선택'} · 장면 ${(node.config?.sceneIndex || 0)+1}${node.config?.slotId ? ` (${node.config.slotId})` : ''}`;
    if (node.type==='publish') return `${(node.config?.platform || 'youtube').toUpperCase()} · ${node.config?.visibility || 'private'} · 서버 세션`;
    if (node.type==='trend' && node.config?.query) return node.config.query;
    if (node.type==='research' && node.config?.limit) return `참고 자료 최대 ${node.config.limit}개`;
    return TYPES[node.type]?.summary || node.type;
  }
  function inspectorTabsHtml() {
    return [['settings','설정'],['results','실행 결과'],['history','변경 기록']].map(([key,label])=>`<button type="button" role="tab" aria-selected="${inspectorTab===key}" aria-controls="wf-overlay-inspector" data-wf-action="inspector-tab" data-tab="${key}" class="${inspectorTab===key?'selected':''}">${label}</button>`).join('');
  }
  function inspectorHtml() {
    const node=selectedNode();
    if (!node) return '<p class="hint">캔버스에서 노드를 선택하세요.</p>';
    if (inspectorTab==='results') return nodeResultsHtml(node);
    if (inspectorTab==='history') return nodeHistoryHtml(node);
    const config=node.config || {};
    let controls='';
    if (node.type==='script') controls=`<label>실행 에이전트<select id="wf-agent" data-wf-config="agent">${['existing','studio','agy','codex','jeo','jeopi','hermes'].map(agent=>`<option value="${agent}" ${(config.agent || 'studio')===agent?'selected':''}>${agent==='existing'?'저장된 편집본 사용':agent==='studio'?'Studio · 규칙 기반':agent.toUpperCase()+' · 외부 연결'}</option>`).join('')}</select></label><label>제작 지시문<textarea id="wf-prompt" data-wf-config="prompt" maxlength="12000" rows="5" placeholder="대상 시청자, 톤, 장면 구성 지시">${escapeHtml(config.prompt || '')}</textarea></label><p class="hint">저장된 편집본 사용은 기존 장면과 음성을 유지합니다. 이 모드에서는 지시문을 사용하지 않습니다. 외부 에이전트는 실제 연결이 필요합니다.</p>`;
    if (node.type==='trend') controls=`<label>검색 키워드<input data-wf-config="query" value="${escapeHtml(config.query || '')}" maxlength="200" placeholder="비워두면 전체 수집 결과"></label><p class="hint">수집된 키워드 중 입력한 문구가 포함된 항목을 사용합니다. 결과가 없으면 실패로 기록됩니다.</p>`;
    if (node.type==='news') controls=`<label>뉴스 검색어<input data-wf-config="query" value="${escapeHtml(config.query || '')}" maxlength="200" placeholder="예: AI 반도체, 금리 인하 (비워두면 에피소드 소재·트렌드 사용)"></label><label>보조 키워드 (쉼표 구분)<input data-wf-config="keywords" value="${escapeHtml(config.keywords || '')}" maxlength="400" placeholder="핵심 키워드1, 키워드2"></label><div class="two-cols"><label>최대 기사 수<input type="number" data-wf-config="maxArticles" min="1" max="20" step="1" value="${config.maxArticles ?? 5}"></label><label>뉴스 출처<select data-wf-config="source"><option value="all" ${(config.source || 'all')==='all'?'selected':''}>통합 뉴스 + 트렌드</option><option value="google_news" ${config.source==='google_news'?'selected':''}>Google News KR</option><option value="trend_news" ${config.source==='trend_news'?'selected':''}>트렌드 연동 뉴스</option></select></label></div><p class="hint">키워드 및 뉴스 검색 결과로부터 시나리오 도입부(훅)와 장면별 구성을 대본 노드에 전달합니다.</p>`;
    if (node.type==='research') controls=`<label>참고 자료 수 (선택)<input type="number" data-wf-config="limit" value="${config.limit ?? ''}" min="1" max="50" step="1" placeholder="전체 자료"></label><p class="hint">채널에 연결된 참고 자료에서 최대 이 수만큼 사용합니다.</p>`;
    if (node.type==='layout') controls=`<label>장면 레이아웃 템플릿<select data-wf-config="preset"><option value="top-image-mid-video" ${(config.preset || 'top-image-mid-video')==='top-image-mid-video'?'selected':''}>상단 이미지·텍스트 + 중단 배경영상·자막 (Premiere 2단)</option><option value="cinematic-seamless" ${config.preset==='cinematic-seamless'?'selected':''}>풀스크린 시네마틱 영상 + 하단 음유 자막 (Seamless)</option><option value="premiere-3tier" ${config.preset==='premiere-3tier'?'selected':''}>상단 HTML 뉴스 배너 + 상단 이미지 + 중단 배경영상·자막 (Premiere 3단)</option><option value="split" ${config.preset==='split'?'selected':''}>상하 분할 기본</option><option value="custom" ${config.preset==='custom'?'selected':''}>사용자 지정 슬롯 유지</option></select></label><div class="two-cols"><label>상단 레이아웃 모듈<select data-wf-config="topSlotRole"><option value="image-gen" ${(config.topSlotRole || 'image-gen')==='image-gen'?'selected':''}>이미지 생성 + 텍스트</option><option value="text-overlay" ${config.topSlotRole==='text-overlay'?'selected':''}>텍스트 전용 레이아웃</option><option value="html-overlay" ${config.topSlotRole==='html-overlay'?'selected':''}>Pencil HTML 오버레이</option></select></label><label>중단 레이아웃 모듈<select data-wf-config="midSlotRole"><option value="video-bg" ${(config.midSlotRole || 'video-bg')==='video-bg'?'selected':''}>Higgsfield 배경 영상</option><option value="image-gen" ${config.midSlotRole==='image-gen'?'selected':''}>배경 이미지</option></select></label></div><label class="generation-checkbox"><input type="checkbox" data-wf-config="enableSubtitles" ${config.enableSubtitles!==false?'checked':''}> 중단 배경 영상 위 자막 레이어 자동 배치</label><label class="generation-checkbox"><input type="checkbox" data-wf-config="enableHtmlOverlay" ${config.enableHtmlOverlay!==false?'checked':''}> Pencil 스타일 HTML 오버레이 슬롯 활성화</label><label class="generation-checkbox"><input type="checkbox" data-wf-config="autoPrompts" ${config.autoPrompts!==false?'checked':''}> 시나리오에서 슬롯별 이미지·Higgsfield 영상 연출 프롬프트 초안 자동 작성</label><p class="hint">연출 초안을 각 장면의 레이아웃 슬롯에 바인딩하며, 스튜디오 편집기에서 위치·크기·용도를 자유롭게 미세 조정할 수 있습니다.</p>`;
    if (node.type==='review') controls=`<label>검토 지침<textarea data-wf-config="instructions" maxlength="2000" rows="5" placeholder="자막, 연출, 사실 확인 등 검토할 항목">${escapeHtml(config.instructions || '')}</textarea></label><p class="hint">결과와 함께 보존되는 검토 지침입니다. 승인하거나 게시하는 자동 규칙이 아닙니다.</p>`;
    if (node.type==='publish') controls=`<div class="two-cols"><label>대상 플랫폼<select data-wf-config="platform"><option value="youtube" ${(config.platform || 'youtube')==='youtube'?'selected':''}>YouTube Studio</option><option value="tiktok" ${config.platform==='tiktok'?'selected':''}>TikTok Studio</option><option value="instagram" ${config.platform==='instagram'?'selected':''}>Instagram</option><option value="other" ${config.platform==='other'?'selected':''}>기타 플랫폼</option></select></label><label>공개 설정<select data-wf-config="visibility"><option value="private" ${(config.visibility || 'private')==='private'?'selected':''}>비공개 (검토용)</option><option value="unlisted" ${config.visibility==='unlisted'?'selected':''}>일부 공개</option><option value="public" ${config.visibility==='public'?'selected':''}>전체 공개</option></select></label></div><label>업로드 제목 템플릿 (선택)<input data-wf-config="titleTemplate" maxlength="200" value="${escapeHtml(config.titleTemplate || '')}" placeholder="{title} · 비워두면 에피소드 제목 사용"></label><label class="generation-checkbox"><input type="checkbox" data-wf-config="autoAttachExport" ${config.autoAttachExport!==false?'checked':''}> 렌더링된 서버 저장소(data/exports) MP4를 비동기 브라우저 세션에 즉시 마운트</label><p class="hint">실행 시 서버 측 비동기 브라우저 세션을 열고 서버 저장소의 MP4 파일을 지정된 채널 업로드 창에 연결합니다.</p>`;
    if (node.type==='generate') controls=generationControlsHtml(node);
    return `<h3>${escapeHtml(nodeCardName(node))}</h3><p class="hint">${escapeHtml(TYPES[node.type]?.summary)}</p><label>노드 이름<input data-wf-field="label" maxlength="80" value="${escapeHtml(node.label || '')}" placeholder="${escapeHtml(TYPES[node.type]?.name)}"></label>${controls}<label>작업 메모<textarea data-wf-field="notes" rows="3" maxlength="2000" placeholder="이 단계의 의도와 수정할 점">${escapeHtml(node.notes || '')}</textarea></label><details class="history-advanced"><summary>캔버스 위치</summary><div class="two-cols"><label>X 위치<input type="number" id="wf-node-x" data-wf-coordinate="x" step="10" min="0" max="10000" value="${Math.round(node.x)}"></label><label>Y 위치<input type="number" id="wf-node-y" data-wf-coordinate="y" step="10" min="0" max="10000" value="${Math.round(node.y)}"></label></div></details><button class="small danger" data-wf-action="confirm-delete-node">노드 삭제</button><p class="hint">필수 단계를 삭제하면 다시 추가하고 연결해야 저장할 수 있습니다.</p>`;
  }
  function mediaPreviewsHtml(value) {
    const urls = [], seen = new Set();
    const allowed = /^\/api\/(uploads|exports)\/[a-zA-Z0-9_-]+\.(png|jpe?g|webp|gif|mp4|webm|mov|mp3|wav|ogg)$/i;
    const visit = (item, depth=0) => {
      if (!item || typeof item !== 'object' || depth > 6 || urls.length >= 12) return;
      for (const [key, child] of Object.entries(item)) {
        if (typeof child === 'string' && ['url','assetUrl','outputUrl','exportUrl'].includes(key) && allowed.test(child) && !seen.has(child)) { seen.add(child); urls.push(child); }
        else if (child && typeof child === 'object') visit(child, depth+1);
        if (urls.length >= 12) break;
      }
    };
    visit(value);
    return urls.map(url => {
      const ext = url.slice(url.lastIndexOf('.')+1).toLowerCase();
      const media = ['mp4','webm','mov'].includes(ext) ? `<video class="node-result-media" controls preload="metadata" src="${escapeHtml(url)}"></video>`
        : ['mp3','wav','ogg'].includes(ext) ? `<audio class="node-result-media" controls preload="metadata" src="${escapeHtml(url)}"></audio>`
        : `<img class="node-result-media" loading="lazy" src="${escapeHtml(url)}" alt="실제 실행 결과 미디어">`;
      return `<figure class="node-result-preview" data-media-preview data-media-state="loading">${media.replace('node-result-media"','node-result-media" data-node-result-media')}<p class="node-result-media-error" data-media-error hidden role="status"></p><figcaption><a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">실제 결과 파일 열기</a></figcaption></figure>`;
    }).join('');
  }
  function factsHtml(value,{includeMedia=true}={}) {
    if (!value || typeof value!=='object') return `<p class="result-copy">${escapeHtml(displayValue(value))}</p>`;
    const labels={message:'설명',agent:'에이전트',mode:'실행 방식',query:'검색 키워드',preset:'레이아웃 프리셋',slotCount:'총 슬롯 수',sceneCount:'장면 수',version:'결과 버전',episodeVersion:'에피소드 버전',model:'생성 모델',slotId:'대상 슬롯',requestId:'요청 ID',providerRequestId:'제공자 요청 ID',generationJobId:'생성 작업 ID',sessionId:'플랫폼 세션 ID',channelName:'대상 채널',platform:'플랫폼',exportUrl:'서버 저장소 MP4',type:'결과 형식',status:'상태',instructions:'검토 지침',sceneId:'대상 장면',outputUrl:'결과 파일'};
    let html=`<dl class="result-facts">${Object.entries(labels).filter(([key])=>value[key]!==undefined && typeof value[key]!=='object').map(([key,label])=>`<div><dt>${label}</dt><dd>${escapeHtml(displayValue(value[key]))}</dd></div>`).join('')}</dl>`;
    for (const [key,label] of [['trends','키워드'],['articles','뉴스 기사'],['references','참고 자료'],['scenes','장면']]) if (Array.isArray(value[key])) html+=`<h4>${label} · ${value[key].length}</h4><ul class="result-list">${value[key].slice(0,12).map(item=>`<li><strong>${escapeHtml(item.headline || item.title || item.keyword || item.name || item.id || label)}</strong>${item.summary || item.text?`<p>${escapeHtml(item.summary || item.text)}</p>`:''}${item.narration?`<p>음성 · ${escapeHtml(item.narration)}</p>`:''}${Array.isArray(item.slots)&&item.slots.length?`<small>레이아웃 슬롯 ${item.slots.length}개 (${escapeHtml(item.slots.map(s=>s.name||s.role).join(', '))})</small>`:''}${item.duration?`<small>${Number(item.duration)}초</small>`:''}</li>`).join('')}</ul>${value[key].length>12?'<p class="hint">전체 내용은 원본 기록에서 확인할 수 있습니다.</p>':''}`;
    if(includeMedia) html+=mediaPreviewsHtml(value);
    if(Array.isArray(value.outputs)) html+=value.outputs.slice(0,8).map(output=>factsHtml(output,{includeMedia:false})).join('');
    return html || '<p class="hint">아래 원본 기록에서 결과를 확인하세요.</p>';
  }
  // Nearest OLDER run (by position in the full runs list, not just the displayed slice) that has
  // an effective output for this node, so a first-of-N-displayed row still diffs correctly.
  function previousNodeOutput(nodeId) {
    const index=runs.findIndex(item=>item.id===activeRun()?.id);
    if (index<0) return undefined;
    for (let i=index+1;i<runs.length;i++) {
      const candidate=effectiveOutput(runs[i],runs[i].nodeRuns?.find(item=>item.nodeId===nodeId));
      if (candidate!==undefined) return candidate;
    }
    return undefined;
  }
  function resultSourceRunButton(record,currentRunId) {
    const sourceRunId=record?.reusedFrom || record?.retainedFrom || record?.staleFrom;
    if(!sourceRunId || sourceRunId===currentRunId || !runs.some(run=>run.id===sourceRunId))return '';
    return `<button type="button" class="small quiet wf-result-source-run" data-wf-action="select-run" data-id="${escapeHtml(sourceRunId)}" aria-label="출처 실행 ${escapeHtml(sourceRunId)} 보기">출처 실행 보기</button>`;
  }
  function nodeResultsHtml(node,runControlId='wf-inspector-run') {
    const run=activeRun(),record=run?.nodeRuns?.find(item=>item.nodeId===node.id);
    const snapshotNode=run?.workflowSnapshot?.nodes.find(item=>item.id===node.id);
    const inputIds=run?.workflowSnapshot?.edges.filter(edge=>edge.target===node.id).map(edge=>edge.source) || [];
    const seconds=record?.startedAt && record?.completedAt ? Math.max(0,(new Date(record.completedAt)-new Date(record.startedAt))/1000).toFixed(1):null;
    const runSelect=`<label>실행 선택<select id="${escapeHtml(runControlId)}" aria-label="노드 실행 선택">${runs.length?runs.map(item=>`<option value="${escapeHtml(item.id)}" ${item.id===run?.id?'selected':''}>${stamp(item.createdAt)} · v${escapeHtml(item.workflowVersion)} · ${escapeHtml(STATUS[item.status] || item.status)}</option>`).join(''):'<option>실행 기록 없음</option>'}</select></label>`;
    if (!record) return `<h3>${escapeHtml(nodeName(node))}</h3>${runSelect}<p class="history-empty">이 노드는 선택한 실행에 포함되지 않았습니다.</p>`;
    const cardState=nodeRunState(record,record.skipReason==='user');
    const provenance=resultProvenance(record);
    const errorText=historyErrorText(record.error);
    const afterOutput=effectiveOutput(run,record);
    const beforeOutput=previousNodeOutput(node.id);
    const diff=diffNodeOutputs(node.type,beforeOutput,afterOutput);
    const diffText=beforeOutput===undefined ? '첫 실행입니다' : diff.state==='same' ? '변경 없음' : '';
    const diffRows=diffText?'':diff.changes.map(change=>`<li><span>${escapeHtml(change.label)}</span> <span class="wf-run-diff-field">${escapeHtml(displayValue(change.before))} → ${escapeHtml(displayValue(change.after))}</span></li>`).join('');
    const facts=diffNodeOutputs(node.type,null,afterOutput).changes.slice(0,5);
    const factsRows=facts.map(fact=>`<li><span>${escapeHtml(fact.label)}</span><strong>${escapeHtml(displayValue(fact.after))}</strong></li>`).join('');
    const connectedNodes=inputIds.map(id=>{const result=run.nodeRuns.find(item=>item.nodeId===id);const sourceNode=run.workflowSnapshot?.nodes.find(item=>item.id===id);return {nodeId:id,name:nodeName(sourceNode),status:result?.status,output:effectiveOutput(run,result)};});
    const connectedInputsHtml=connectedNodes.length?`<p class="hint">연결된 입력: ${connectedNodes.map(item=>`${escapeHtml(item.name)} [${escapeHtml(item.nodeId)}]`).join(', ')}</p>`:'';
    return `<h3>${escapeHtml(nodeName(node))}</h3>${runSelect}<p class="hint">실행 당시 워크플로우 v${escapeHtml(run.workflowVersion)} · 에피소드 v${escapeHtml(run.episodeVersion)}<br>${stamp(record.startedAt || run.createdAt)}${seconds?` · ${seconds}초`:''}</p><p class="wf-result-summary"><span class="badge ${cardState.state}">${escapeHtml(cardState.label)}</span>${provenance?` <span class="wf-result-provenance">${escapeHtml(provenance)}</span>`:''}${resultSourceRunButton(record,run.id)}</p>${connectedInputsHtml}${errorText?`<p class="wf-review-warning" role="alert">${escapeHtml(errorText)}</p>`:''}${record.output?.generationJobId?generationJobHtml(record.output.generationJobId):''}<div data-testid="node-result-diff">${diffText?`<p class="hint">${diffText}</p>`:`<ul class="wf-run-diff-list">${diffRows}</ul>`}</div><ul data-testid="node-result-facts">${factsRows}</ul>${afterOutput!==undefined?`<div data-testid="node-result-content">${factsHtml(afterOutput)}</div>`:''}${nodeLogsHtml(record)}${!facts.length && afterOutput===undefined?'<p class="hint">기록된 결과가 없습니다.</p>':''}<details class="history-advanced" data-testid="node-result-raw"><summary>고급 · 입력 / 출력 원본</summary><pre class="history-snapshot">${escapeHtml(JSON.stringify({status:record.status,error:record.error,logs:record.logs??record.log,reusedFrom:record.reusedFrom,retainedFrom:record.retainedFrom,staleFrom:record.staleFrom,config:snapshotNode?.config,output:record.output,retainedOutput:record.retainedOutput,connectedNodes},null,2))}</pre></details>`;
  }
  function nodeHistoryHtml(node) {
    const entry=selectedVersion(),previous=entry?.snapshot?.nodes.find(item=>item.id===node.id);
    return `<h3>${escapeHtml(nodeName(node))}</h3><label>비교할 저장 버전<select id="wf-node-history-version">${versions.map(item=>`<option value="${item.version}" ${item.version===entry?.version?'selected':''}>v${item.version} · ${stamp(item.createdAt)}</option>`).join('')}</select></label>${entry?`${changesHtml(nodeChanges(previous,node),escapeHtml,`선택 v${entry.version}`,dirty?'현재 초안':`현재 v${workflow.version}`)}${previous?`<button class="small" data-wf-action="restore-node" ${dirty || saving?'disabled':''}>이 버전의 노드 설정 불러오기</button><p class="hint">이름·메모·설정만 초안에 불러옵니다. 연결과 위치는 유지하며, 저장할 때 새 버전이 됩니다.${dirty?' 먼저 현재 초안을 저장해 주세요.':''}</p>`:'<p class="hint">선택한 버전에 이 노드가 없습니다.</p>'}`:'<p class="hint">워크플로우를 저장하면 노드별 변경 내용을 비교할 수 있습니다.</p>'}`;
  }
  function historyHtml() {
    const entry=selectedVersion();
    if (!entry) return '<div class="panel-body hint">처음 저장한 뒤 버전 비교와 복원을 사용할 수 있습니다.</div>';
    const visibleVersions = historyVersionsExpanded ? versions : versions.slice(0, 5);
    const versionsMore = !historyVersionsExpanded && versions.length > 5 ? `<button type="button" class="small quiet" data-wf-action="history-versions-more">이전 버전 더 보기</button>` : '';
    return `<div class="history-layout"><nav class="history-versions" aria-label="워크플로우 버전">${visibleVersions.map(item=>`<button class="history-version ${item.version===entry.version?'selected':''}" data-wf-action="history-version" data-version="${item.version}" aria-pressed="${item.version===entry.version}"><strong>v${item.version}${item.version===workflow.version?' · 현재':''}</strong><span>${escapeHtml(historyReason(item.reason))}</span><small>${stamp(item.createdAt)}</small></button>`).join('')}${versionsMore}</nav><div class="history-comparison"><div class="row between history-compare-heading"><div><h3>v${entry.version} → ${dirty?'현재 초안':`현재 v${workflow.version}`}</h3><p class="hint">노드 설정, 위치와 연결 변경을 비교합니다.</p></div><button data-wf-action="restore-workflow" ${dirty || saving || entry.version===workflow.version?'disabled':''}>이 버전으로 복원</button></div>${dirty?'<p class="wf-review-warning">먼저 현재 초안을 저장해야 복원할 수 있습니다.</p>':''}${changesHtml(workflowChanges(entry.snapshot,workflow),escapeHtml,`선택 v${entry.version}`,dirty?'현재 초안':`현재 v${workflow.version}`)}<details class="history-advanced"><summary>고급 · 원본 기록 JSON</summary><pre class="history-snapshot">${escapeHtml(JSON.stringify(entry.snapshot,null,2))}</pre></details></div></div>`;
  }
  function generationInput(node=selectedNode()) {
    const target=liveEpisode(episodeId) || (generationTargetEpisode?.id===episodeId?generationTargetEpisode:null);
    if(node?.type!=='generate')return {episodeId,sceneId:null,sceneIndex:null,model:'',prompt:'',params:{},stableTargetMissing:true};
    const sceneId=node.config?.sceneId;
    const index=sceneId?target?.scenes?.findIndex(scene=>scene.id===sceneId):Number(node.config?.sceneIndex ?? 0);
    const scene=Number.isInteger(index)&&index>=0?target?.scenes?.[index]:null;
    const slotId=node.config?.slotId || null,slot=slotId?scene?.slots?.find(item=>item.id===slotId):null;
    return {nodeId:node.id,episodeId,sceneId:scene?.id || null,sceneIndex:index,sceneTitle:scene?.title || '',slotId,model:node.config?.model || '',prompt:node.config?.prompt || slot?.prompt || scene?.text || target?.topic || '',params:copy(node.config?.params || {}),stableTargetMissing:!scene || Boolean(slotId&&!slot)};
  }
  // Single source of truth for "what will this execution touch": the server's last /plan
  // response. No client-built selectedStages/startStage/resumeRunId anywhere downstream.
  function generationSelection() {
    return pendingPlan?.selectedStages || [];
  }
  function generationOptions() {
    return {execution:pendingExecution,disclosure:copy(disclosure),expectedWorkflowVersion:workflow?.version,expectedEpisodeVersion:liveEpisode(episodeId)?.version};
  }
  function generationInputKey() {
    return JSON.stringify({workflow,episode:liveEpisode(episodeId),options:generationOptions()});
  }
  function assertGenerationInput(input) {
    if(input.stableTargetMissing || !input.sceneId || !Number.isInteger(input.sceneIndex))throw new Error('생성 대상 장면 또는 슬롯을 확인할 수 없습니다. 대상을 다시 선택하세요.');
    return input;
  }
  function invalidateGenerationEstimate() {
    generationEstimate=null;generationEstimateKey='';generationEstimateError='';generationEstimateAcknowledged=false;
    const dialog=$('#wf-confirm-dialog');if(dialog?.open)refreshDialogConfirmation();
  }
  function quoteLabel(plan) {
    return plan?.aggregate?.quoted===true?`${JSON.stringify(plan.aggregate.totalCost ?? plan.aggregate)} ${plan.aggregate.currency || ''}`.trim():'';
  }
  // "소스 준비": the FIRST generate node in topological order. The server planner (contract 5C)
  // computes what free preparation that node's own chain needs (plan.deferredStages/notice);
  // the client no longer statically guesses a storyboard/script ancestor (that missed
  // intermediate producers like layout -- see the 'all ten roles' regression).
  function firstGenerationNode() {
    return graphOrder(workflow.nodes,workflow.edges).map(id=>workflow.nodes.find(node=>node.id===id)).find(node=>node?.type==='generate') || null;
  }
  async function loadGenerationEstimate() {
    if(typeof disclosure.containsSyntheticMedia!=='boolean'||!disclosure.rationale.trim())throw new Error('AI 사용 공개 여부와 판단 근거를 먼저 선택하세요.');
    const epoch=contextEpoch,dialogEpoch=confirmDialogEpoch,targetId=workflow?.id,targetEpisodeId=episodeId;
    await beforeRun?.(targetEpisodeId);
    if(epoch!==contextEpoch)throw new Error('프로젝트 또는 워크플로우가 변경되었습니다.');
    await save();
    if(epoch!==contextEpoch || workflow?.id!==targetId)throw new Error('프로젝트 또는 워크플로우가 변경되었습니다.');
    // Woke from the save() await after the user already closed/switched the dialog (U-shaped:
    // dialogEpoch only moves forward via the close listener) -- save() itself still completed
    // (never skipped), but this session is over: stop before the quote POST and loading state.
    if(dialogEpoch!==confirmDialogEpoch)return;
    for(const node of workflow.nodes.filter(node=>generationSelection().includes(node.id)&&node.type==='generate'))assertGenerationInput(generationInput(node));
    const key=generationInputKey(),options=generationOptions(),request=++generationEstimateRequest;
    // Per-request guard (not just contextEpoch): a response is stale if the dialog session that
    // asked for it has since closed/switched (dialogEpoch) or a newer quote superseded it
    // (request) -- either way it must never write result/error/loading into a different session.
    const stale=()=>epoch!==contextEpoch || dialogEpoch!==confirmDialogEpoch || request!==generationEstimateRequest;
    generationEstimateLoading=true;invalidateGenerationEstimate();
    try {
      const plan=await post(`/api/workflows/${targetId}/quote`,{episodeId:targetEpisodeId,...options});
      if(stale() || key!==generationInputKey())return;
      if(!plan?.id || !plan.fingerprint || !plan.candidate || !Array.isArray(plan.nodes))throw new Error('서버의 전체 후보 견적을 확인할 수 없습니다.');
      generationEstimate=plan;generationEstimateKey=key;generationConsentSnapshot={workflowId:targetId,episodeId:targetEpisodeId,key,options};
    } catch(error) {if(!stale())generationEstimateError=error.message;}
    finally {
      // generationEstimateLoading must release whenever THIS is still the most-recently-issued
      // request, independent of dialogEpoch/contextEpoch: it is a simple in-flight lock on the
      // 견적 button (line ~829) and the confirm button (refreshDialogConfirmation), not session
      // data. Gating it on the full stale() (as the reopen below correctly does) meant the very
      // first Escape/취소 before a quote resolved left it stuck true forever -- no other call
      // ever both re-ran loadGenerationEstimate() (to reset it) and was still "the latest"
      // (since the button that starts a new request was itself disabled by the stuck flag).
      if(request===generationEstimateRequest)generationEstimateLoading=false;
      if(!stale()){paint();$('#wf-confirm-dialog')?.showModal();}
    }
  }
  function refreshDialogConfirmation() {
    const dialog=$('#wf-confirm-dialog');if(!dialog||!generationConsent)return;
    const valid=generationEstimate?.id&&generationEstimateKey===generationInputKey()&&Date.parse(generationEstimate.expiresAt)>Date.now();
    if(!valid) {
      dialog.querySelector('[data-generation-quote]')?.remove();
      for(const cost of dialog.querySelectorAll('[data-generation-cost]'))cost.textContent='새 견적 필요';
    }
    const confirm=dialog.querySelector('[data-wf-action="confirm-generation-run"]');
    if(confirm)confirm.disabled=generationEstimateLoading||!valid||(!generationEstimate.aggregate?.quoted&&!generationEstimateAcknowledged);
    const acknowledgement=dialog.querySelector('#wf-estimate-ack');if(acknowledgement)acknowledgement.checked=generationEstimateAcknowledged;
  }
  function dialogsHtml() {
    const entry=versions.find(item=>item.version===restoreVersion),plan=generationEstimate,valid=Boolean(plan?.id&&generationEstimateKey===generationInputKey()&&Date.parse(plan.expiresAt)>Date.now());
    const targets=workflow?.nodes.filter(node=>generationSelection().includes(node.id)&&node.type==='generate').map(node=>generationInput(node)) || [];
    const quotedNodes=plan?.nodes?.map(node=>({...plan.candidate.nodes?.find(input=>input.nodeId===node.nodeId),...node})) || targets;
    const rows=quotedNodes.map(node=>`<li data-generation-node="${escapeHtml(node.nodeId)}"><strong>${escapeHtml(node.nodeId)}</strong><dl class="wf-review-facts"><div><dt>장면 / 슬롯</dt><dd>${escapeHtml(node.sceneId)} / ${escapeHtml(node.slotId || '장면 전체')}</dd></div><div><dt>모델</dt><dd>${escapeHtml(node.model)}</dd></div><div><dt>입력 / 매개변수</dt><dd><pre class="history-snapshot">${escapeHtml(JSON.stringify(node.input || {prompt:node.prompt,params:node.params},null,2))}</pre></dd></div><div><dt>비용</dt><dd data-generation-cost>${node.quoted===true?escapeHtml(JSON.stringify(node.cost)):'견적 미확인'}</dd></div></dl></li>`).join('');
    const generationDialog=`<p>선택한 모든 생성 노드와 대상의 정확한 입력·비용을 확인하세요. 견적과 실행은 명시적으로 요청할 때만 진행합니다.</p><p>에피소드: ${escapeHtml(episodeId)} · 선택 노드: ${escapeHtml(generationSelection().join(', '))}</p><label>플랫폼 AI 사용 공개 결정<select id="wf-disclosure"><option value="" ${disclosure.containsSyntheticMedia===null?'selected':''}>아직 답하지 않음</option><option value="true" ${disclosure.containsSyntheticMedia===true?'selected':''}>공개 필요</option><option value="false" ${disclosure.containsSyntheticMedia===false?'selected':''}>공개 불필요</option></select></label><label>판단 근거<textarea id="wf-disclosure-rationale" maxlength="2000">${escapeHtml(disclosure.rationale)}</textarea></label><ul class="result-list">${rows}</ul><button data-wf-action="prepare-generation-source" data-tooltip="비용이 드는 생성 전에 대본·스토리보드 등 준비 단계만 먼저 실행합니다. 이미 준비됐다면 비용 확인으로 바로 진행해도 됩니다.">소스·대본 먼저 준비</button><button data-wf-action="quote-generation" ${generationEstimateLoading?'disabled':''}>전체 후보 견적 확인</button>${generationEstimateError?`<p class="wf-review-warning" role="alert">${escapeHtml(generationEstimateError)}</p>`:''}${plan?`<div data-generation-quote><p class="generation-quote">전체 비용: ${escapeHtml(quoteLabel(plan) || '견적 미확인')}</p><p>후보 fingerprint: <code data-testid="generation-fingerprint">${escapeHtml(plan.fingerprint)}</code></p><p>견적 만료: ${escapeHtml(plan.expiresAt)}</p><details><summary>서버의 정확한 전체 후보</summary><pre class="history-snapshot">${escapeHtml(JSON.stringify(plan.candidate,null,2))}</pre></details>${!plan.aggregate?.quoted?`<label class="generation-checkbox"><input id="wf-estimate-ack" type="checkbox" data-wf-action="estimate-ack" ${generationEstimateAcknowledged?'checked':''}> 모든 미확인 견적에 대해 비용을 모르는 상태로 실행함을 확인합니다.</label>`:''}</div>`:''}`;
    return `<dialog id="wf-confirm-dialog" class="wf-overlay" aria-labelledby="wf-confirm-title"><div class="wf-overlay-header"><div><span class="eyebrow">${generationConsent?'GENERATION APPROVAL':'VERSION RESTORE'}</span><h2 id="wf-confirm-title">${generationConsent?'전체 후보 생성 승인':'이전 버전을 새 버전으로 복원'}</h2></div><button type="button" data-wf-action="close-overlay" aria-label="확인 창 닫기">닫기</button></div><div class="wf-overlay-body">${generationConsent?generationDialog:`<p>현재 v${workflow?.version}은 기록에 보존됩니다. 선택한 v${entry?.version || ''}의 내용을 새 버전으로 저장합니다.</p>${entry?changesHtml(workflowChanges(workflow,entry.snapshot),escapeHtml,'현재 내용','복원할 내용'):''}`}</div><div class="dialog-actions"><button type="button" data-wf-action="close-dialog">취소</button><button type="button" class="primary" data-wf-action="${generationConsent?'confirm-generation-run':'confirm-restore'}" ${generationConsent&&(!valid||generationEstimateLoading||(!plan?.aggregate?.quoted&&!generationEstimateAcknowledged))?'disabled':''}>${generationConsent?'전체 비용 확인 후 생성 실행':'새 버전으로 복원'}</button></div></dialog>`;
  }
  function generationControlsHtml(node) {
    const config=node.config || {};
    const selectedEpisode=liveEpisode(episodeId) || (generationTargetEpisode?.id===episodeId ? generationTargetEpisode : null);
    const configuredIndex=Math.max(0,Number(config.sceneIndex) || 0);
    const selectedScene=config.sceneId ? selectedEpisode?.scenes?.find(item=>item.id===config.sceneId) : selectedEpisode?.scenes?.[configuredIndex];
    const selectedSceneIndex=selectedEpisode?.scenes?.findIndex(item=>item.id===selectedScene?.id);
    const displaySceneIndex=Number.isInteger(selectedSceneIndex) && selectedSceneIndex>=0 ? selectedSceneIndex : configuredIndex;
    const schema=models.some(model=>model.id===config.model)?modelSchemas.get(config.model):null;
    const availableModels=models.some(model=>model.id===config.model)?models:[{id:config.model || DEFAULT_GENERATION_MODEL,name:`${config.model || DEFAULT_GENERATION_MODEL} · 현재 목록에서 확인 필요`},...models];
    const status=generationStatus || {};
    const verified=status.available===true && (status.authenticated===true || status.authentication==='authenticated');
    const configured=status.configured===true || status.authentication==='configured' || status.authenticated==='configured';
    const provider=verified?{label:'사용 가능',tone:'lime',detail:'Higgsfield 연결과 인증을 확인했습니다.'}:configured?{label:'설정됨 · 확인 필요',tone:'',detail:'설정은 있지만 실제 사용 가능 여부를 확인하지 못했습니다.'}:status.available===true?{label:'가용성 확인 필요',tone:'',detail:'제공자 응답은 받았지만 인증 상태를 확인하지 못했습니다.'}:{label:'미설정 또는 사용 불가',tone:'coral',detail:'Higgsfield 연결을 확인하세요.'};
    const fields=(schema?.parameters || []).filter(field=>field.name!=='prompt' && !/array|object/.test(field.type));
    const requiredFields=fields.filter(field=>field.required);
    const optionalFields=fields.filter(field=>!field.required);
    const requiredParams=requiredFields.map(field=>generationParameterHtml(field,config.params || {})).join('');
    const optionalParams=optionalFields.map(field=>generationParameterHtml(field,config.params || {})).join('');
    const params=schema?`${requiredParams}${optionalParams?`<details class="generation-advanced"><summary>선택 설정</summary>${optionalParams}</details>`:''}`:'<p class="hint">모델 정보를 불러오면 설정 항목을 표시합니다.</p>';
    const sceneSlots = Array.isArray(selectedScene?.slots) ? selectedScene.slots.filter(s => s.role === 'video-bg' || s.role === 'image-gen') : [];
    const slotSelector = sceneSlots.length ? `<label>대상 레이아웃 슬롯 (선택)<select data-wf-config="slotId"><option value="">장면 전체 (기본)</option>${sceneSlots.map(s => `<option value="${escapeHtml(s.id)}" ${config.slotId === s.id ? 'selected' : ''}>${escapeHtml(s.name)} (${escapeHtml(s.role)})</option>`).join('')}</select></label>` : '';
    return `<p class="generation-flow" aria-label="생성 단계"><strong>1 프롬프트</strong><span aria-hidden="true">→</span><strong>2 설정</strong><span aria-hidden="true">→</span><strong>3 확인 후 실행</strong><span aria-hidden="true">→</span><strong>결과</strong></p><div class="generation-connection" role="status" aria-live="polite"><span class="badge ${provider.tone}">${provider.label}</span><p class="hint">${escapeHtml(generationError || status.detail || provider.detail)}</p><button class="small" data-wf-action="refresh-generation">연결·모델 확인</button></div><p class="generation-target"><strong>대상</strong> ${escapeHtml(selectedEpisode?.title || '에피소드 미선택')} · 장면 ${displaySceneIndex+1}${selectedScene?.title?` · ${escapeHtml(selectedScene.title)}`:''}${config.slotId?` · 슬롯 ${escapeHtml(config.slotId)}`:''}</p><label>생성 모델<select data-wf-config="model" id="wf-generation-model">${availableModels.map(model=>`<option value="${escapeHtml(model.id)}" ${model.id===(config.model || DEFAULT_GENERATION_MODEL)?'selected':''}>${escapeHtml(model.name || model.id)}${model.type?` · ${escapeHtml(model.type)}`:''}</option>`).join('')}</select></label><label>대상 장면 번호<input type="number" min="1" max="60" step="1" data-wf-config="sceneIndex" value="${displaySceneIndex+1}"></label>${slotSelector}<label>생성 지시문<textarea id="wf-generation-prompt" aria-describedby="generation-safety" data-wf-config="prompt" maxlength="4000" rows="5" placeholder="비워두면 대상 슬롯·장면의 연출 프롬프트 또는 에피소드 주제를 사용합니다.">${escapeHtml(config.prompt || '')}</textarea></label>${schema?`<fieldset class="generation-parameters"><legend>필수 모델 설정</legend>${requiredParams || '<p class="hint">필수 추가 설정이 없습니다.</p>'}${optionalParams?`<details class="generation-advanced"><summary>선택 설정</summary>${optionalParams}</details>`:''}</fieldset>`:params}<p id="generation-safety" class="generation-safety wf-review-warning">이 화면을 여는 동안 생성 요청·저장·비용은 발생하지 않습니다. 실행 전 비용 견적과 별도 확인을 거칩니다. 실행하면 선택한 장면·레이아웃 슬롯에 결과를 자동 적용하고 이어서 렌더합니다. 실패하거나 중단된 결과만 실행 결과에서 별도로 적용할 수 있습니다.</p>`;
  }
  function generationParameterHtml(field,params) {
    const value=params[field.name] ?? field.default ?? '',name=escapeHtml(field.name),required=field.required?'required':'';
    const caption=`${name}${field.required?' · 필수':''}`;
    const fieldType=field.type?.split('|').find(type=>type!=='null') || 'string';
    if (Array.isArray(field.enum)) return `<label>${caption}<select data-wf-param="${name}" data-param-type="${escapeHtml(field.type)}" ${required}><option value="">모델 기본값</option>${field.enum.map(item=>`<option value="${escapeHtml(item)}" ${String(item)===String(value)?'selected':''}>${escapeHtml(item)}</option>`).join('')}</select></label>`;
    if (fieldType==='boolean') return `<label class="generation-checkbox"><input type="checkbox" data-wf-param="${name}" data-param-type="boolean" ${value===true?'checked':''}>${caption}</label>`;
    if (['integer','number'].includes(fieldType)) return `<label>${caption}<input type="number" data-wf-param="${name}" data-param-type="${field.type}" value="${escapeHtml(value)}" ${Number.isFinite(field.minimum)?`min="${field.minimum}"`:''} ${Number.isFinite(field.maximum)?`max="${field.maximum}"`:''} step="${field.type==='integer'?'1':'any'}" ${required}></label>`;
    return `<label>${caption}<input data-wf-param="${name}" data-param-type="string" value="${escapeHtml(value)}" maxlength="4000" ${required}></label>`;
  }
  async function loadGeneration() {
    const target=selected,model=selectedNode()?.config?.model || 'seedance_2_5',sequence=++generationLoad;
    generationError='';
    const [status,catalog]=await Promise.allSettled([api('/api/generation/status'),api('/api/generation/models')]);
    if(sequence!==generationLoad)return;
    if(status.status==='fulfilled')generationStatus=status.value;else {generationStatus=null;generationError=status.reason.message;}
    if(catalog.status==='fulfilled')models=Array.isArray(catalog.value)?catalog.value:catalog.value.models || [];
    else {models=[];generationError=catalog.reason.message;}
    if(models.some(item=>item.id===model)) {
      try {const schema=await api(`/api/generation/models?model=${encodeURIComponent(model)}`);if(sequence!==generationLoad)return;modelSchemas.set(model,schema);}
      catch(error) {if(sequence!==generationLoad)return;modelSchemas.delete(model);generationError=error.message;}
    } else if(catalog.status==='fulfilled')generationError=`저장된 모델 ${model}은 현재 연결의 목록에 없습니다. 아래에서 사용할 모델을 직접 선택해 주세요.`;
    if(sequence===generationLoad && selected===target && selectedNode()?.config?.model===model && inspectorTab==='settings')refreshInspector();
  }
  function generationJobHtml(id) {
    const job=generationJobs.get(id),error=generationJobErrors.get(id);
    if(!job)return `<section class="generation-connection"><h4>생성 요청 기록</h4><p class="hint">${escapeHtml(error || '기존 생성 요청의 상태를 확인하고 있습니다.')}</p><button class="small" data-wf-action="refresh-generation-job" data-id="${escapeHtml(id)}">상태 다시 확인</button></section>`;
    const recoverable=['polling_failed','import_failed','manual_recovery'].includes(job.status);
    const canApply=job.status==='completed' && !job.applied;
    return `<section class="generation-connection" data-testid="generation-recovery"><h4>생성 요청 · ${escapeHtml(STATUS[job.status] || job.status)}</h4>${factsHtml({model:job.model,providerRequestId:job.providerRequestId,sceneId:job.sceneId,episodeVersion:job.episodeVersion,outputs:job.outputs})}${job.error || error?`<p class="wf-review-warning">${escapeHtml(error || job.error)}</p>`:''}<div class="row"><button class="small" data-wf-action="${recoverable?'recover-generation-job':'refresh-generation-job'}" data-id="${escapeHtml(id)}" ${pending?'disabled':''}>상태 다시 확인</button>${canApply?`<button class="small" data-wf-action="apply-generation-job" data-id="${escapeHtml(id)}" ${pending || hasEpisodeChanges?.(job.episodeId)?'disabled':''}>장면에 적용</button>`:''}</div><p class="hint">${job.applied?'생성 결과가 장면에 적용되었습니다.':canApply?'이미 생성한 파일을 적용합니다. 새 생성 요청은 보내지 않습니다.':'상태 확인은 기존 요청 ID만 조회하며 새로 생성하지 않습니다.'}</p>${hasEpisodeChanges?.(job.episodeId)?'<p class="wf-review-warning">이 에피소드의 편집을 먼저 저장해 주세요. 현재 초안은 유지됩니다.</p>':''}${!job.applied?'<p class="wf-review-warning">워크플로우 재실행은 새 생성 요청이며 추가 비용이 발생할 수 있습니다. 먼저 기존 결과를 확인해 주세요.</p>':''}</section>`;
  }
  async function loadGenerationJob(id) {
    clearTimeout(generationTimer);
    try {generationJobs.set(id,await api(`/api/generations/${encodeURIComponent(id)}`));generationJobErrors.delete(id);}
    catch(error) {generationJobErrors.set(id,error.message);}
    const isSelected=host?.isConnected && inspectorTab==='results' && activeRun()?.nodeRuns?.find(node=>node.nodeId===selected)?.output?.generationJobId===id;
    if(isSelected) {
      refreshInspector();
      if(['queued','submitting','pending','in_progress','downloading'].includes(generationJobs.get(id)?.status))generationTimer=setTimeout(()=>loadGenerationJob(id),2200);
    }
  }
  function refreshInspector() {
    const panels=[...host?.querySelectorAll('#wf-overlay-inspector') || []]; if (!panels.length) return;
    const focused=document.activeElement;
    const selector=focused?.dataset.wfConfig?`[data-wf-config="${focused.dataset.wfConfig}"]`:focused?.dataset.wfField?`[data-wf-field="${focused.dataset.wfField}"]`:null;
    panels.forEach(panel=>{const active=panel.contains(focused),start=active?focused.selectionStart:null,end=active?focused.selectionEnd:null,scroll=panel.scrollTop;panel.innerHTML=inspectorHtml();panel.scrollTop=scroll;if(active && selector){const replacement=panel.querySelector(selector);replacement?.focus({preventScroll:true});if(typeof start==='number' && replacement?.setSelectionRange && !['number','checkbox'].includes(replacement.type))replacement.setSelectionRange(start,end);}});
    syncMutationControls();
  }
  // Prerequisite walking is server-authoritative now (POST /plan via executionRequest). This
  // stays a cheap synchronous pre-check for things the client already knows for free -- EXCEPT
  // for a publish target's nearest-review approval, which only the server's planExecution()
  // (via a dry-run stageSelection(), the exact same check the real run enforces) can answer
  // correctly -- see checkPublishReadiness(). publishReadinessResult is that answer, fetched
  // read-only and cached per node/request by the open-stage-overlay handler before this runs.
  function stageInfo() {
    const node=selectedNode();
    if (!node) return {node:null,state:'blocked',text:'노드를 선택하면 실행할 단계를 확인할 수 있습니다.',canResume:false};
    if (mutationReason()) return {node,state:'blocked',text:mutationReason(),canResume:false};
    if (isNodeSkipped(node.id)) return {node,state:'blocked',text:'건너뛰기가 설정된 노드입니다. 건너뛰기를 해제한 뒤 실행하세요.',canResume:false};
    if (node.type==='publish') {
      const result=publishReadinessResult?.nodeId===node.id ? publishReadinessResult : null;
      // No settled answer yet (still in flight, or none was ever requested for this node): fail
      // closed rather than show a false 'idle'. The open-stage-overlay handler always awaits
      // checkPublishReadiness() before first paint, so in practice this only shows transiently.
      if (!result) return {node,state:'blocked',text:'서버에서 게시 준비 상태를 확인하는 중입니다…',canResume:false};
      if (result.blocked) return {node,state:'blocked',text:result.message || '게시할 수 없습니다. 다시 열어 확인하세요.',canResume:false};
    }
    const record=activeRun()?.nodeRuns?.find(item=>item.nodeId===node.id);
    const cardState=nodeRunState(record,false);
    if (cardState.state==='failed') return {node,state:'failed',text:'이전 실행이 실패했습니다. 완료된 선행 단계는 재사용하며 다시 시작할 수 있습니다.',canResume:true};
    if (['completed','approved','awaiting_review'].includes(cardState.state)) return {node,state:'completed',text:'선택한 단계가 완료되었습니다. 새 실행으로 다시 시작할 수 있습니다.',canResume:false};
    return {node,state:'idle',text:'선택한 단계부터 실행할 준비가 되었습니다. 필요한 선행 단계는 함께 실행되거나 재사용됩니다.',canResume:false};
  }
  // Read-only, version-guarded /plan probe for ONE publish target node -- never requestPlan()
  // (which does beforeRun+save, both mutating), so merely opening the overlay can never save,
  // run, or call a provider. The server's planExecution() dry-runs the exact same stageSelection()
  // a real run uses (workflows.mjs:387-397), so this is never a second, divergent algorithm --
  // it is the server's own answer, only displayed. Deliberately NOT awaited by its caller: the
  // dialog must open immediately in the 'checking'/disabled state (stageInfo()'s own default
  // while publishReadinessResult is unset for this node) so a slow or unresponsive server never
  // leaves the user with no dialog and no way to Escape/cancel -- this only patches the live DOM
  // via updateOverlayUi() once an answer actually lands (self-contained on every outcome, so any
  // future caller doesn't also have to remember to re-render). Fails closed (state stays
  // 'blocked') on dirty drafts (would check the stale saved graph, not what's on screen), missing
  // project/episode, network/HTTP errors, and any response that arrives after local state moved
  // on (a newer check superseded it, a draft edit landed, the project/episode/workflow version
  // changed, or nothing is awaiting an answer anymore because the dialog already closed -- see
  // the close listener's own publishReadinessRequest++).
  async function checkPublishReadiness(node) {
    const request=++publishReadinessRequest,epoch=contextEpoch,startRevision=revision,targetId=workflow?.id,workflowVersion=workflow?.version,targetEpisodeId=episodeId,episodeVersion=liveEpisode(targetEpisodeId)?.version;
    const stale=()=>request!==publishReadinessRequest || epoch!==contextEpoch || revision!==startRevision || workflow?.id!==targetId || workflow?.version!==workflowVersion || episodeId!==targetEpisodeId || liveEpisode(targetEpisodeId)?.version!==episodeVersion;
    if (dirty) { publishReadinessResult={nodeId:node.id,blocked:true,message:'저장되지 않은 변경이 있습니다. 먼저 저장한 뒤 게시 준비 상태를 확인하세요.'}; updateOverlayUi(); return; }
    // Separate from `dirty` (the workflow graph's own draft flag): hasEpisodeChanges tracks
    // unsaved edits made elsewhere (e.g. the scene/Studio editor) against the SAME episode.
    // Those are invisible to `dirty` but requestPlan's real beforeRun()->save() path silently
    // persists them and bumps episode.version the moment the user actually clicks Start --
    // invalidating the exact episodeVersion match this readiness check just said was fine.
    if (hasEpisodeChanges?.(targetEpisodeId)) { publishReadinessResult={nodeId:node.id,blocked:true,message:'에피소드에 저장되지 않은 변경이 있습니다. 먼저 저장한 뒤 게시 준비 상태를 확인하세요.'}; updateOverlayUi(); return; }
    if (!targetId || !targetEpisodeId) { publishReadinessResult={nodeId:node.id,blocked:true,message:'프로젝트와 에피소드를 선택하세요.'}; updateOverlayUi(); return; }
    try {
      const plan=await post(`/api/workflows/${targetId}/plan`,{episodeId:targetEpisodeId,execution:{mode:'node',targetNodeId:node.id},expectedWorkflowVersion:workflowVersion,expectedEpisodeVersion:episodeVersion});
      if (stale()) return;
      publishReadinessResult={nodeId:node.id,blocked:Boolean(plan.blocked),message:plan.blocked?.message || ''};
      updateOverlayUi();
    } catch (error) {
      if (stale()) return;
      publishReadinessResult={nodeId:node.id,blocked:true,message:'게시 준비 상태를 확인하지 못했습니다. 다시 열어 확인하세요.'};
      updateOverlayUi();
    }
  }
  function stageDialogHtml() {
    const info=stageInfo();
    return `<div class="wf-overlay-header"><div><span class="eyebrow">STAGE CONTROL</span><h2 id="wf-stage-title">선택 단계 실행</h2></div><button type="button" data-wf-action="close-overlay" aria-label="단계 실행 닫기">닫기</button></div><p id="wf-stage-status" aria-live="polite" data-stage-state="${info.state}"><strong>${escapeHtml(info.node ? nodeName(info.node) : '선택된 노드 없음')}</strong><br>${escapeHtml(info.text)}</p><p class="hint">필수 선행 출력과 현재 에피소드·워크플로우 버전을 확인한 뒤 요청합니다. 생성 단계는 비용 확인 후 실행됩니다.</p><div class="dialog-actions"><button type="button" ${info.canResume?'':'class="primary" '}data-wf-action="stage-start" id="wf-stage-start" ${info.state==='blocked'||info.state==='running'||!info.node?'disabled':''}>선택 단계 시작</button>${info.canResume?`<button type="button" class="primary" data-wf-action="resume-stage">실패 실행에서 재개</button>`:''}</div>`;
  }
  // "전체 실행" keep/refresh/cancel decision when the plan found already-completed nodes (contract 2.3).
  function runAllDialogHtml() {
    const plan=runAllDialog?.plan;
    const completed=plan?.completedNodeIds.length ?? 0;
    const keepHint = plan?.nothingToRun ? '<small id="wf-run-all-keep-hint" class="hint">남은 노드 없음</small>' : '';
    return `<div class="wf-overlay-header"><h2 id="wf-run-all-title">전체 실행</h2><button type="button" data-wf-action="close-overlay" aria-label="전체 실행 닫기">닫기</button></div><div class="wf-overlay-body"><p>이미 완료된 노드 ${completed}개가 있습니다. 새로 실행할까요?</p></div><div class="dialog-actions"><span class="wf-run-all-keep"><button type="button" data-wf-action="run-all-keep" ${plan?.nothingToRun?'disabled':''} ${plan?.nothingToRun?'aria-describedby="wf-run-all-keep-hint"':''}>완료 노드 유지, 남은 노드만 실행</button>${keepHint}</span><button type="button" class="primary" data-wf-action="run-all-refresh">완료 노드도 새로 실행</button><button type="button" data-wf-action="close-overlay">취소</button></div>`;
  }
  function resultsDialogHtml() {
    const node=selectedNode();
    return `<div class="wf-overlay-header"><div><span class="eyebrow">RUN RESULTS</span><h2 id="wf-results-title">실행 결과와 기록</h2></div><button type="button" data-wf-action="close-overlay" aria-label="실행 결과 닫기">닫기</button></div><div id="wf-overlay-body" class="wf-overlay-body"><div id="wf-overlay-results-runs">${runsHtml()}</div><div id="wf-overlay-result-inspector">${node ? nodeResultsHtml(node,'wf-results-run') : '<p class="hint">캔버스에서 노드를 선택하세요.</p>'}</div></div>`;
  }
  // ---- Authoring: quick-add palette, duplicate, tidy, AI blueprint ---------------------------------
  // Everything below edits the unsaved draft only. Nothing here saves, renders, quotes, generates or publishes.
  const BLUEPRINT_STYLES = {news:'뉴스 브리핑',explainer:'설명형',['short-hook']:'숏폼 후킹'};
  const anchorNode = () => workflow?.nodes.find(node=>node.id===selected) || null;
  const linksFrom = type => { const anchor=anchorNode(); return anchor && isDownstreamStage(anchor.type,type) ? anchor : null; };
  const busyReason = () => mutationReason() || (saving || pending ? '현재 작업이 끝난 뒤 다시 시도하세요.' : '');
  const reportAuthoringError = error => toast(error?.status===409&&!error.code?'워크플로우가 다른 작업에서 변경됐습니다. 현재 편집을 보존했습니다.':(error?.message || '요청을 처리하지 못했습니다.'),true);
  function setAuthoringStatus(text='') {
    authoringStatus=text;clearTimeout(authoringTimer);authoringTimer=null;
    const element=$('#wf-authoring-status');if(element)element.textContent=text;
    if(text)authoringTimer=setTimeout(()=>{authoringTimer=null;authoringStatus='';const current=$('#wf-authoring-status');if(current)current.textContent='';},9000);
  }
  function resetBlueprintResult() {
    blueprintRequest++;blueprintAbort?.abort();blueprintAbort=null;blueprint=blueprintIdle();
  }
  function resetAuthoring() {
    resetBlueprintResult();blueprintForm=blueprintFormIdle();palette=paletteIdle();setAuthoringStatus('');
  }
  function paletteMatches(query=palette.query) {
    const words=String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
    return TYPE_ORDER.filter(type=>{const haystack=`${TYPES[type].name} ${TYPES[type].summary} ${type}`.toLowerCase();return words.every(word=>haystack.includes(word));});
  }
  function palettePreviewText() {
    const reason=busyReason();
    if(reason)return `노드를 추가할 수 없습니다: ${reason}`;
    if((workflow?.nodes.length || 0)>=128)return '노드는 128개까지 추가할 수 있습니다.';
    if(!paletteMatches().length)return '일치하는 노드 종류가 없습니다.';
    const info=TYPES[palette.type];
    const spliceAnchor=palette.afterNodeId?workflow?.nodes.find(node=>node.id===palette.afterNodeId):null;
    if(spliceAnchor)return `${info.name} 노드를 ‘${nodeName(spliceAnchor)}’ 바로 뒤에 연결해 삽입합니다. 저장하기 전까지 초안으로만 남습니다.`;
    const anchor=linksFrom(palette.type);
    return anchor
      ? `${info.name} 노드를 추가하고 ‘${nodeName(anchor)}’에서 연결합니다. 저장하기 전까지 초안으로만 남습니다.`
      : `${info.name} 노드를 연결 없이 추가합니다. 추가한 뒤 직접 연결하세요. 저장하기 전까지 초안으로만 남습니다.`;
  }
  function paletteOptionsHtml(matches) {
    const anchor=anchorNode();
    return matches.map(type=>{
      const info=TYPES[type],active=type===palette.type,links=Boolean(anchor && isDownstreamStage(anchor.type,type));
      return `<li role="option" id="wf-add-option-${type}" class="wf-palette-option${active?' active':''}" data-palette-type="${type}" aria-selected="${active}" style="--node-color:${info.color}"><span class="wf-palette-icon" aria-hidden="true">${info.icon}</span><span class="wf-palette-copy"><strong>${escapeHtml(info.name)}</strong><small>${escapeHtml(info.summary)}</small></span>${links?'<span class="badge">선택 노드에서 연결</span>':''}</li>`;
    }).join('');
  }
  // Node-add dialog = searchable palette. #wf-add-type stays as a visually hidden native <select> that always
  // mirrors the active option, so assistive technology, session gating and older flows keep one value holder.
  function addNodeDialogHtml() {
    const matches=paletteMatches(),full=(workflow?.nodes.length || 0)>=128;
    if(matches.length && !matches.includes(palette.type))palette.type=matches[0];
    return `<div class="wf-overlay-header"><div><span class="eyebrow">ADD NODE</span><h2 id="wf-add-node-title">실행 흐름에 노드 추가</h2></div><button type="button" data-wf-action="close-overlay" aria-label="노드 추가 닫기">닫기</button></div><div class="wf-overlay-body"><label for="wf-add-search">노드 종류 검색<input id="wf-add-search" type="text" role="combobox" aria-expanded="true" aria-controls="wf-add-listbox" aria-autocomplete="list" aria-activedescendant="${matches.includes(palette.type)?`wf-add-option-${palette.type}`:''}" autocomplete="off" spellcheck="false" maxlength="40" placeholder="예: 대본, 렌더, 생성 · ↑↓ 이동 · Enter 추가" value="${escapeHtml(palette.query)}"></label><ul id="wf-add-listbox" class="wf-palette-list" role="listbox" aria-label="노드 종류">${paletteOptionsHtml(matches)}</ul><p id="wf-add-empty" class="hint" ${matches.length?'hidden':''}>일치하는 노드 종류가 없습니다. 다른 검색어를 입력하세요.</p><label>노드 이름 (선택)<input id="wf-add-label" maxlength="80" placeholder="기본 이름 사용" value="${escapeHtml(palette.label || '')}"></label><select id="wf-add-type" class="wf-visually-hidden" tabindex="-1" aria-hidden="true" ${full?'disabled':''}>${TYPE_ORDER.map(type=>`<option value="${type}" ${type===palette.type?'selected':''}>${escapeHtml(TYPES[type].name)}</option>`).join('')}</select><p id="wf-add-node-preview" class="hint" role="status" aria-live="polite">${escapeHtml(palettePreviewText())}</p><div class="dialog-actions"><button type="button" data-wf-action="close-overlay">취소</button><button type="button" data-wf-action="add-node" data-wf-managed="palette">추가하고 설정 열기</button><button type="button" class="primary" data-wf-action="quick-add" data-wf-managed="palette">노드 추가</button></div></div>`;
  }
  function refreshPalette() {
    const dialog=$('#wf-add-node-dialog');if(!dialog)return;
    const matches=paletteMatches();
    if(matches.length && !matches.includes(palette.type))palette.type=matches[0];
    const list=dialog.querySelector('#wf-add-listbox'),search=dialog.querySelector('#wf-add-search'),select=dialog.querySelector('#wf-add-type'),empty=dialog.querySelector('#wf-add-empty'),preview=dialog.querySelector('#wf-add-node-preview');
    if(list)list.innerHTML=paletteOptionsHtml(matches);
    if(empty)empty.hidden=Boolean(matches.length);
    if(select && select.value!==palette.type)select.value=palette.type;
    if(search)search.setAttribute('aria-activedescendant',matches.includes(palette.type)?`wf-add-option-${palette.type}`:'');
    if(preview)preview.textContent=palettePreviewText();
    dialog.querySelector('.wf-palette-option.active')?.scrollIntoView({block:'nearest'});
    refreshAuthoringControls();
  }
  function openQuickAdd({trigger=null,point=null,afterNodeId=null}={}) {
    const dialog=$('#wf-add-node-dialog');if(!dialog || !workflow)return;
    const anchor=afterNodeId?(workflow.nodes.find(node=>node.id===afterNodeId) || null):anchorNode();
    const first=anchor?TYPE_ORDER.find(type=>isDownstreamStage(anchor.type,type)):null;
    palette={...paletteIdle(),type:first || TYPE_ORDER[0],defaultType:first || TYPE_ORDER[0],point,afterNodeId};
    dialog.innerHTML=addNodeDialogHtml();
    rememberOverlay(trigger || host.querySelector('[data-wf-action="open-add-node"]') || $('#workflow-canvas'));
    refreshAuthoringControls();
    if(!dialog.open)dialog.showModal();
    dialog.querySelector('#wf-add-search')?.focus({preventScroll:true});
  }
  function canvasPoint(clientX,clientY) {
    const canvas=$('#workflow-canvas');
    if(!canvas || canvas.dataset.layout==='stacked' || !(scale>0))return null;
    const rect=canvas.getBoundingClientRect();
    return {x:(clientX-rect.left-pan.x)/scale,y:(clientY-rect.top-pan.y)/scale};
  }
  // Top-left of the desired footprint: centered on the double-click point, else on the viewport center.
  function paletteSpot() {
    if(!palette.point && palette.afterNodeId) {
      const after=workflow?.nodes.find(node=>node.id===palette.afterNodeId);
      if(after)return {x:Math.max(0,snapToGrid(after.x+WIDTH+60)),y:Math.max(0,snapToGrid(after.y))};
    }
    const canvas=$('#workflow-canvas');
    let center=palette.point;
    if(!center && canvas && canvas.dataset.layout!=='stacked' && canvas.clientWidth && scale>0)center={x:(canvas.clientWidth/2-pan.x)/scale,y:(canvas.clientHeight/2-pan.y)/scale};
    if(!center)return {x:Math.max(30,Math.round((100-pan.x)/scale)),y:Math.max(30,Math.round((120-pan.y)/scale))};
    return {x:Math.max(0,snapToGrid(center.x-WIDTH/2)),y:Math.max(0,snapToGrid(center.y-HEIGHT/2))};
  }
  // Adds the chosen palette node through addWorkflowNode (limits, id and edge validation) WITHOUT splicing it into
  // existing edges, then links selected -> new through connect() when the new type is a downstream stage.
  // Node + link are one undo step (shared history group).
  function quickAdd({openSettings=false}={}) {
    const reason=busyReason();
    if(reason)throw new Error(reason);
    if(!workflow)throw new Error('워크플로우를 먼저 만드세요.');
    const type=TYPES[palette.type]?palette.type:$('#wf-add-type')?.value;
    if(!TYPES[type])throw new Error('추가할 노드 종류를 선택하세요.');
    if(workflow.nodes.length>=128)throw new Error('노드는 128개까지 사용할 수 있습니다.');
    const label=$('#wf-add-label')?.value || '',config=type==='generate'?generationConfig(0):defaultNodeConfig(type,models[0]?.id || DEFAULT_GENERATION_MODEL);
    const slot=findWorkflowNodeSlot(workflow.nodes,paletteSpot());
    if(!slot)throw new Error('캔버스에 새 노드를 놓을 빈 공간이 없습니다. 기존 노드를 정리한 뒤 다시 시도하세요.');
    const spliceTarget=palette.afterNodeId?workflow.nodes.find(node=>node.id===palette.afterNodeId):null;
    const anchor=spliceTarget || linksFrom(type),id=newId(),group=`quick-add:${id}`;
    drafts.closeGroup();
    workflow=addWorkflowNode(workflow,type,{id,x:slot.x,y:slot.y,label,config,...(spliceTarget?{afterNodeId:spliceTarget.id,link:true}:{link:false})});
    selected=id;inspectorTab='settings';connecting=null;palette.afterNodeId=null;
    $('#wf-add-node-dialog')?.close();
    overlayTrigger=null;overlayNodeId=null;overlayAction=null;overlayScope=null;
    changed(group);
    let linkError='';
    if(!spliceTarget && anchor)try{connect(anchor.id,id,{group,repaint:false});}catch(error){linkError=error.message;}
    drafts.closeGroup();
    paint();
    revealNode(selectedNode());
    const name=nodeName(workflow.nodes.find(node=>node.id===id));
    setAuthoringStatus(spliceTarget
      ? `‘${name}’ 노드를 ‘${nodeName(spliceTarget)}’ 뒤에 연결해 추가했습니다. 저장하기 전까지 초안입니다.`
      : anchor&&!linkError
        ? `‘${name}’ 노드를 추가하고 ‘${nodeName(anchor)}’에서 연결했습니다. 저장하기 전까지 초안입니다.`
        : `‘${name}’ 노드를 추가했습니다.${linkError?` 연결하지 못했습니다: ${linkError}`:' 연결되지 않았습니다. 출력 → 입력으로 직접 연결하세요.'}`);
    if(openSettings) {
      const dialog=$('#wf-tools-dialog'),trigger=host.querySelector('[data-wf-action="open-tools"]');
      if(dialog){overlayTrigger=trigger;if(!dialog.open)dialog.showModal();}
    } else focusNode(id);
  }
  function duplicateNode(nodeId=selected) {
    const reason=busyReason();
    if(reason)throw new Error(reason);
    const source=workflow?.nodes.find(node=>node.id===nodeId);
    if(!source)throw new Error('복제할 노드를 선택하세요.');
    if(workflow.nodes.length>=128)throw new Error('노드는 128개까지 사용할 수 있습니다.');
    let x=(Number(source.x) || 0)+40,y=(Number(source.y) || 0)+40;
    for(let step=0;step<128 && workflow.nodes.some(node=>node.x===x && node.y===y);step++){x+=40;y+=40;}
    x=Math.min(10000,x);y=Math.min(10000,y);
    const id=newId(),clone={...copy(source),id,x,y},nodes=[...workflow.nodes];
    nodes.splice(nodes.indexOf(source)+1,0,clone);
    drafts.closeGroup();
    workflow={...workflow,nodes};selected=id;inspectorTab='settings';connecting=null;
    changed();paint();revealNode(clone);focusNode(id);
    setAuthoringStatus(`‘${nodeName(source)}’ 노드를 복제했습니다. 설정은 복사했고 연결은 복사하지 않았습니다. 저장하기 전까지 초안입니다.`);
  }
  function tidyLayout() {
    const positions=tidyWorkflowLayout(workflow.nodes,workflow.edges);
    let moved=0;
    for(const node of workflow.nodes) {
      const next=positions.get(node.id);
      if(next && (node.x!==next.x || node.y!==next.y)){node.x=next.x;node.y=next.y;moved++;}
    }
    drafts.closeGroup();
    if(!moved){setAuthoringStatus('이미 정리된 배치입니다. 변경하지 않았습니다.');return;}
    changed();needsFit=true;paint();
    setAuthoringStatus(`${moved}개 노드를 단계 순서의 열로 정리했습니다. 연결은 바꾸지 않았고 한 번에 실행 취소할 수 있습니다.`);
  }

  // ---- AI blueprint (read-only proposal -> preview -> explicit apply to the unsaved draft) ----------
  function normalizeBlueprint(result) {
    if(!result || typeof result!=='object' || !Array.isArray(result.nodes) || !Array.isArray(result.edges) || !result.nodes.length || result.nodes.some(node=>!node || typeof node!=='object') || result.edges.some(edge=>!edge || typeof edge!=='object'))throw new Error('제안 형식이 올바르지 않습니다. 현재 초안은 바뀌지 않았습니다.');
    const strings=value=>(Array.isArray(value)?value:[]).filter(item=>typeof item==='string' && item.trim()).map(item=>item.trim());
    return {name:typeof result.name==='string'?result.name.trim():'',nodes:copy(result.nodes),edges:copy(result.edges),rationale:strings(result.rationale),warnings:strings(result.warnings)};
  }
  // Only nodes and edges are replaced; the workflow keeps its own name (and id/version) unless the name is empty.
  function blueprintCandidate(proposal) {
    return {...copy(workflow),name:workflow?.name?.trim()?workflow.name:(proposal.name || '새 제작 워크플로우'),nodes:copy(proposal.nodes),edges:copy(proposal.edges)};
  }
  function blueprintChanges(candidate) {
    return workflowChanges({name:candidate.name,nodes:workflow.nodes,edges:workflow.edges},{name:candidate.name,nodes:candidate.nodes,edges:candidate.edges});
  }
  function blueprintResultHtml() {
    if(blueprint.status==='loading')return '<p class="hint">규칙 기반 구성안을 만드는 중입니다… 아직 아무것도 저장하거나 실행하지 않았습니다.</p>';
    if(blueprint.status==='error')return `<p class="wf-ai-alert" role="alert">초안을 만들지 못했습니다: ${escapeHtml(blueprint.error)}</p>`;
    if(blueprint.status!=='ready' || !blueprint.proposal)return '<p class="hint">아직 만든 초안이 없습니다. 주제를 입력하고 ‘초안 만들기’를 누르세요. 이 창을 여는 것만으로는 서버에 요청하지 않습니다.</p>';
    const proposal=blueprint.proposal,candidate=blueprintCandidate(proposal),order=graphOrder(candidate.nodes,candidate.edges),seen=new Set(order),byId=new Map(candidate.nodes.map(node=>[node.id,node]));
    const stages=[...order,...candidate.nodes.filter(node=>!seen.has(node.id)).map(node=>node.id)].map(id=>byId.get(id)).filter(Boolean);
    const count=(field,kind)=>blueprint.changes.filter(change=>change.field===field && change.kind===kind).length;
    const nodesAdded=count('node','added'),nodesRemoved=count('node','removed'),edgesAdded=count('edge','added'),edgesRemoved=count('edge','removed'),other=blueprint.changes.length-nodesAdded-nodesRemoved-edgesAdded-edgesRemoved;
    return `<div class="wf-ai-preview" data-blueprint-preview><div class="row between"><strong data-blueprint-name>${escapeHtml(proposal.name || '이름 없는 구성안')}</strong><span class="row"><span class="badge">규칙 기반 구성안</span><span class="badge">${candidate.nodes.length}개 노드</span></span></div><h3>단계 순서</h3><ol class="wf-ai-stages" data-blueprint-stages>${stages.map(node=>`<li><strong>${escapeHtml(TYPES[node.type]?.name || '알 수 없는 단계')}</strong>${node.label?` · ${escapeHtml(node.label)}`:''}</li>`).join('')}</ol>${proposal.rationale.length?`<h3>구성 근거</h3><ul data-blueprint-rationale>${proposal.rationale.map(text=>`<li>${escapeHtml(text)}</li>`).join('')}</ul>`:''}${proposal.warnings.length?`<h3>확인 필요</h3><ul class="wf-ai-warnings" data-blueprint-warnings>${proposal.warnings.map(text=>`<li>${escapeHtml(text)}</li>`).join('')}</ul>`:''}<h3>현재 초안과 비교</h3><p data-blueprint-diff>노드 +${nodesAdded} −${nodesRemoved} · 연결 +${edgesAdded} −${edgesRemoved}${other>0?` · 그 밖의 변경 ${other}`:''}</p><details class="history-advanced"><summary>변경 내용 자세히 보기</summary>${changesHtml(blueprint.changes,escapeHtml,'현재 초안','규칙 기반 구성안')}</details>${blueprint.errors.length?`<p class="wf-ai-alert" role="alert">이 구성안은 현재 검증을 통과하지 못해 적용할 수 없습니다: ${escapeHtml(blueprint.errors.join(' '))}</p>`:''}${blueprint.applyError?`<p class="wf-ai-alert" role="alert">${escapeHtml(blueprint.applyError)}</p>`:''}</div>`;
  }
  function blueprintDialogHtml() {
    const form=blueprintForm;
    return `<div class="wf-overlay-header"><div><span class="eyebrow">AI BLUEPRINT</span><h2 id="wf-blueprint-title">AI 구성 · 규칙 기반 구성안</h2></div><button type="button" data-wf-action="close-overlay" aria-label="AI 구성 닫기">닫기</button></div><div class="wf-overlay-body"><p class="hint">주제를 입력하면 단계 구성 초안을 제안합니다. 규칙 기반 초안이며 AI가 생성한 결과가 아닙니다. 제안은 미리보기일 뿐 저장·실행·생성·견적·게시를 하지 않습니다.</p><label for="wf-blueprint-topic">주제 (필수 · 300자 이내)<input id="wf-blueprint-topic" maxlength="300" required aria-required="true" aria-describedby="wf-blueprint-topic-error" autocomplete="off" placeholder="예: 금리 인하가 가계에 미치는 영향" value="${escapeHtml(form.topic)}"></label><p id="wf-blueprint-topic-error" class="wf-ai-alert" hidden></p><label for="wf-blueprint-style">스타일<select id="wf-blueprint-style">${Object.entries(BLUEPRINT_STYLES).map(([value,name])=>`<option value="${value}" ${form.style===value?'selected':''}>${escapeHtml(name)}</option>`).join('')}</select></label><label class="wf-ai-check" for="wf-blueprint-generation"><input type="checkbox" id="wf-blueprint-generation" aria-describedby="wf-blueprint-generation-hint" ${form.includeGeneration?'checked':''}><span>Higgsfield 생성 노드 포함</span></label><p id="wf-blueprint-generation-hint" class="hint">Higgsfield 생성 노드는 실행 전 견적과 사용자 승인이 필요합니다.</p><label class="wf-ai-check" for="wf-blueprint-publish"><input type="checkbox" id="wf-blueprint-publish" aria-describedby="wf-blueprint-publish-hint" ${form.includePublish?'checked':''}><span>플랫폼 공개 노드 포함</span></label><p id="wf-blueprint-publish-hint" class="hint">공개 노드는 사람의 검토와 채널 승인 뒤에만 게시되며 자동 게시하지 않습니다.</p><div class="row"><button type="button" id="wf-blueprint-generate" data-wf-action="blueprint-generate" aria-busy="false">초안 만들기</button><button type="button" class="quiet" id="wf-blueprint-reset" data-wf-action="blueprint-reset" ${blueprint.status==='idle'?'hidden':''}>${blueprint.status==='loading'?'요청 취소':'결과 지우기'}</button></div><div id="wf-blueprint-result" class="wf-ai-result" role="status" aria-live="polite" aria-busy="${blueprint.status==='loading'}" tabindex="-1">${blueprintResultHtml()}</div><p id="wf-blueprint-lock" class="wf-ai-alert" hidden></p><div class="dialog-actions"><button type="button" data-wf-action="close-overlay">취소</button><button type="button" class="primary" id="wf-blueprint-apply" data-wf-action="blueprint-apply" data-wf-managed="blueprint" disabled>캔버스에 적용</button></div></div>`;
  }
  function renderBlueprint() {
    const dialog=$('#wf-blueprint-dialog');if(!dialog)return;
    const result=dialog.querySelector('#wf-blueprint-result'),generate=dialog.querySelector('#wf-blueprint-generate'),reset=dialog.querySelector('#wf-blueprint-reset'),topic=dialog.querySelector('#wf-blueprint-topic'),topicError=dialog.querySelector('#wf-blueprint-topic-error');
    const loading=blueprint.status==='loading',generateHadFocus=document.activeElement===generate;
    if(result){result.innerHTML=blueprintResultHtml();result.setAttribute('aria-busy',String(loading));}
    if(generate){generate.disabled=loading;generate.setAttribute('aria-busy',String(loading));generate.textContent=loading?'초안 만드는 중…':'초안 만들기';}
    if(reset){reset.hidden=blueprint.status==='idle';reset.textContent=loading?'요청 취소':'결과 지우기';}
    if(topicError){topicError.hidden=!blueprint.topicError;topicError.textContent=blueprint.topicError;if(blueprint.topicError)topicError.setAttribute('role','alert');else topicError.removeAttribute('role');}
    if(topic){if(blueprint.topicError)topic.setAttribute('aria-invalid','true');else topic.removeAttribute('aria-invalid');}
    if(blueprint.topicError)topic?.focus({preventScroll:true});
    else if(generateHadFocus && loading)(reset && !reset.hidden ? reset : result)?.focus({preventScroll:true});
    refreshAuthoringControls();
  }
  function openBlueprint(trigger) {
    const dialog=$('#wf-blueprint-dialog');if(!dialog || !workflow)return;
    rememberOverlay(trigger);
    dialog.innerHTML=blueprintDialogHtml();
    refreshAuthoringControls();
    if(!dialog.open)dialog.showModal();
    dialog.querySelector('#wf-blueprint-topic')?.focus({preventScroll:true});
  }
  async function generateBlueprint() {
    if(blueprint.status==='loading')return;
    const topic=blueprintForm.topic.trim();
    if(!topic || topic.length>300){
      blueprintRequest++;blueprint={...blueprintIdle(),topicError:!topic?'주제를 입력하세요.':'주제는 300자 이내로 입력하세요.'};renderBlueprint();return;
    }
    blueprintAbort?.abort();
    const controller=new AbortController(),request=++blueprintRequest,key=stashKey(),epoch=contextEpoch;
    blueprintAbort=controller;
    blueprint={...blueprintIdle(),status:'loading'};
    renderBlueprint();
    let next;
    try {
      const response=await api('/api/agent/operations/workflow_propose_blueprint',{method:'POST',signal:controller.signal,body:JSON.stringify({arguments:{topic,style:blueprintForm.style,includeGeneration:blueprintForm.includeGeneration,includePublish:blueprintForm.includePublish}})});
      if(response?.ok===false)throw new Error(response.error || '구성안을 받지 못했습니다.');
      const proposal=normalizeBlueprint(response?.result),candidate=blueprintCandidate(proposal);
      next={...blueprintIdle(),status:'ready',proposal,errors:workflowErrors(candidate),changes:blueprintChanges(candidate),key,epoch,revision};
    } catch(error) {
      if(error?.name==='AbortError')return;
      next={...blueprintIdle(),status:'error',error:error?.message || '요청을 처리하지 못했습니다.'};
    } finally {
      if(blueprintAbort===controller)blueprintAbort=null;
    }
    if(request!==blueprintRequest || !host?.isConnected || epoch!==contextEpoch || key!==stashKey())return;
    blueprint=next;renderBlueprint();
  }
  // Replaces the DRAFT graph with the previewed proposal as one undo step. Never saves.
  function applyBlueprint() {
    const reason=busyReason();
    if(reason){blueprint.applyError=reason;renderBlueprint();throw new Error(reason);}
    if(blueprint.status!=='ready' || !blueprint.proposal)throw new Error('먼저 초안을 만드세요.');
    if(blueprint.key!==stashKey() || blueprint.epoch!==contextEpoch)throw new Error('워크플로우가 바뀌었습니다. 초안을 다시 만드세요.');
    const candidate=blueprintCandidate(blueprint.proposal);
    if(blueprint.revision!==revision) {
      blueprint.revision=revision;blueprint.errors=workflowErrors(candidate);blueprint.changes=blueprintChanges(candidate);
      blueprint.applyError='현재 초안이 바뀌어 비교를 새로 계산했습니다. 변경 내용을 다시 확인한 뒤 적용하세요.';
      renderBlueprint();return;
    }
    const errors=workflowErrors(candidate);
    if(errors.length){blueprint.errors=errors;renderBlueprint();throw new Error(`이 구성안은 검증을 통과하지 못해 적용할 수 없습니다: ${errors.join(' ')}`);}
    drafts.closeGroup();
    workflow={...workflow,name:candidate.name,nodes:candidate.nodes,edges:candidate.edges};
    selected=graphOrder(workflow.nodes,workflow.edges)[0] || workflow.nodes[0].id;
    connecting=null;needsFit=true;autoFit=true;
    changed('ai');drafts.closeGroup();
    resetBlueprintResult();
    $('#wf-blueprint-dialog')?.close();
    overlayTrigger=null;overlayNodeId=null;overlayAction=null;overlayScope=null;
    paint();
    host.querySelector('[data-wf-action="open-blueprint"]')?.focus({preventScroll:true});
    setAuthoringStatus('규칙 기반 구성안을 캔버스 초안에 적용했습니다. 아직 저장하지 않았습니다. 확인한 뒤 직접 저장하세요.');
  }
  // Lock-dependent state of controls that syncMutationControls deliberately skips (data-wf-managed).
  function refreshAuthoringControls() {
    if(!host)return;
    const reason=busyReason();
    const add=$('#wf-add-node-dialog');
    if(add) {
      const full=(workflow?.nodes.length || 0)>=128,none=!paletteMatches().length;
      add.querySelectorAll('[data-wf-managed="palette"]').forEach(button=>{button.disabled=Boolean(reason) || full || none;});
    }
    const apply=$('#wf-blueprint-apply');
    if(apply)apply.disabled=blueprint.status!=='ready' || blueprint.errors.length>0 || Boolean(reason);
    const note=$('#wf-blueprint-lock');
    if(note){note.hidden=!reason;note.textContent=reason?`지금은 캔버스에 적용할 수 없습니다: ${reason}`:'';}
  }

  function connectDialogHtml() {
    const nodes = workflow?.nodes || [];
    const optionsFor = selectedId => nodes.map(node => `<option value="${escapeHtml(node.id)}" ${selectedId === node.id ? 'selected' : ''}>${escapeHtml(nodeName(node))} · ${escapeHtml(node.id)}</option>`).join('');
    const target=nodes.find(node=>node.id===connectionNodeId);
    return `<div class="wf-overlay-header"><div><span class="eyebrow">NODE CONNECTION</span><h2 id="wf-connect-title">${target?`${escapeHtml(nodeName(target))} · 입력·출력 연결`:'노드 연결 편집'}</h2></div><button type="button" data-wf-action="close-overlay" aria-label="노드 연결 닫기">닫기</button></div><div class="wf-overlay-body"><form id="wf-connect-dialog-form"><label>출발 노드<select id="wf-connect-source" name="source" required><option value="">출력 노드를 선택하세요</option>${optionsFor(connecting)}</select></label><label>도착 노드<select id="wf-connect-target" name="target" required><option value="">입력 노드를 선택하세요</option>${optionsFor(null)}</select></label><p class="hint">연결 추가·제거는 초안만 바꾸며 자동 저장하지 않습니다. 순환·자기 연결·중복 연결은 허용되지 않습니다. 단절되거나 필수 역할 경계가 없는 초안은 다시 연결해야 그래프 저장이 가능합니다.</p><div class="dialog-actions"><button type="button" data-wf-action="close-overlay">닫기</button><button type="submit" class="primary" data-tooltip="초안에 연결을 추가합니다. 서버에 반영하려면 별도로 그래프를 저장하세요.">초안에 연결 추가</button></div></form><h3>${target?'이 노드의 입력·출력':'기존 연결'}</h3><div class="wf-connection-list">${connectionsHtml(target?.id)}</div><p class="hint">${escapeHtml(mutationReason() || '제거한 연결은 실행 취소로 복원할 수 있습니다. 미디어·실행 기록은 삭제하지 않습니다.')}</p></div>`;
  }
  function ensureAuxiliaryUi() {
    if(!workflow) {
      if(project) {
        const title=$('.empty h2'),message=$('.empty p');
        if(title)title.textContent='프로젝트 워크플로우를 선택하세요';
        if(message)message.textContent='저장된 프로젝트 그래프를 선택하거나, 공용 템플릿을 선택한 뒤 프로젝트용 복사본 만들기를 눌러 시작하세요. 목록이 비어 있으면 새로고침하세요. 공용 템플릿도 없다면 먼저 템플릿을 명시적으로 등록해야 합니다. 복사본을 만들기 전에는 새 구성·편집·저장을 할 수 없으며, 이 화면을 여는 것만으로 저장·생성·실행하지 않습니다.';
      }
      return;
    }
    const layout=$('.wf-layout');
    if (layout && !$('#wf-focused-node')) layout.insertAdjacentHTML('beforebegin', `<section id="wf-focused-node" class="panel wf-focused-node" aria-label="선택한 노드"><div><span class="eyebrow">SELECTED NODE</span><h2 data-focused-name></h2><p class="hint" data-focused-id></p><p class="hint" data-focused-status></p></div><div class="row"><button type="button" data-wf-action="node-tools" aria-haspopup="dialog">노드 설정 편집</button><button type="button" data-wf-action="node-results" aria-haspopup="dialog">실행 결과·입력 보기</button><button type="button" data-wf-action="scene-editor" aria-haspopup="dialog">장면 편집기</button><button type="button" data-wf-action="connections" aria-haspopup="dialog">연결 보기</button><button type="button" data-wf-action="input" aria-haspopup="dialog">입력 선택</button><button type="button" data-wf-action="output" aria-haspopup="dialog">출력 선택</button><button type="button" data-wf-action="node-history" aria-haspopup="dialog">변경 기록</button></div></section>`);
    const toolbar=$('.wf-toolbar');
    if (toolbar && owns(workflow) && workflow.templateId && !toolbar.querySelector('[data-wf-action="rollup-preview"]')) toolbar.insertAdjacentHTML('beforeend', '<button type="button" class="small" data-wf-action="rollup-preview" aria-haspopup="dialog">공용 템플릿 반영 미리보기</button>');
    if (!$('#wf-rollup-dialog')) host.insertAdjacentHTML('beforeend', '<dialog id="wf-rollup-dialog" class="wf-overlay" aria-labelledby="wf-rollup-title"><div class="wf-overlay-header"><h2 id="wf-rollup-title">공용 템플릿 반영 미리보기</h2><button type="button" data-wf-action="close-overlay">닫기</button></div><div class="wf-overlay-body" id="wf-rollup-body"></div><div class="dialog-actions"><button type="button" data-wf-action="close-overlay">취소</button><button type="button" class="primary" data-wf-action="rollup-confirm">확인하고 템플릿 새 버전 만들기</button></div></dialog>');
    const canvas=$('#workflow-canvas');
    if (canvas && !$('#wf-minimap')) canvas.insertAdjacentHTML('beforeend',`<div id="wf-minimap" class="wf-minimap" tabindex="0" role="application" aria-label="워크플로우 미니맵. 화살표로 이동하고 노드를 선택하세요."><div id="wf-minimap-world">${minimapHtml()}</div><div id="wf-minimap-viewport" aria-hidden="true"></div></div>`);
    const header=host?.querySelector('.wf-graph-panel .panel-header .row:last-child');
    if (header && !header.querySelector('[data-wf-action="open-tools"]')) header.insertAdjacentHTML('beforeend','<button class="small" type="button" data-wf-action="open-tools">노드 도구</button><button class="small" type="button" data-wf-action="open-results">결과·기록</button><button class="small" type="button" data-wf-action="open-stage-overlay">단계 실행</button><button class="small" type="button" data-wf-action="canvas-menu" aria-haspopup="menu" aria-label="캔버스 메뉴">⋯ 메뉴</button>');
    if (host && !$('#wf-tools-dialog')) host.insertAdjacentHTML('beforeend',`<dialog id="wf-tools-dialog" class="wf-overlay" aria-labelledby="wf-tools-title"><div class="wf-overlay-header"><div><span class="eyebrow">NODE TOOLS</span><h2 id="wf-tools-title">선택한 노드 도구</h2></div><button type="button" data-wf-action="close-overlay" aria-label="노드 도구 닫기">닫기</button></div><div class="wf-inspector-tabs" role="tablist" aria-label="노드 도구 탭">${inspectorTabsHtml()}</div><div class="wf-overlay-body" id="wf-overlay-inspector" role="tabpanel" tabindex="0">${inspectorHtml()}</div></dialog><dialog id="wf-results-dialog" class="wf-overlay" aria-labelledby="wf-results-title">${resultsDialogHtml()}</dialog><dialog id="wf-stage-dialog" class="wf-overlay" aria-labelledby="wf-stage-title">${stageDialogHtml()}</dialog>`);
    if (host && !$('#wf-add-node-dialog')) host.insertAdjacentHTML('beforeend', `<dialog id="wf-add-node-dialog" class="wf-overlay" role="dialog" aria-label="노드 빠른 추가 팔레트">${addNodeDialogHtml()}</dialog><dialog id="wf-blueprint-dialog" class="wf-overlay" role="dialog" aria-labelledby="wf-blueprint-title">${blueprintDialogHtml()}</dialog><dialog id="wf-connect-dialog" class="wf-overlay" aria-labelledby="wf-connect-title">${connectDialogHtml()}</dialog><dialog id="wf-workflow-dialog" class="wf-overlay" aria-labelledby="wf-workflow-title"><div class="wf-overlay-header"><div><span class="eyebrow">WORKFLOW SETTINGS</span><h2 id="wf-workflow-title">워크플로 설정</h2></div><button type="button" data-wf-action="close-overlay" aria-label="워크플로 설정 닫기">닫기</button></div><div class="wf-overlay-body"><label>워크플로 이름<input id="wf-workflow-name" data-workflow-name maxlength="160" value="${escapeHtml(workflow?.name || '')}"></label><p class="hint">대본 → 스토리보드 → 렌더 → 사람의 검토가 필수입니다. 트렌드와 리서치는 선택 단계입니다.</p></div></dialog><dialog id="wf-delete-node-dialog" class="wf-overlay" aria-labelledby="wf-delete-node-title"><div class="wf-overlay-header"><div><span class="eyebrow">REMOVE NODE</span><h2 id="wf-delete-node-title">노드 삭제 확인</h2></div><button type="button" data-wf-action="close-overlay" aria-label="노드 삭제 취소">닫기</button></div><div class="wf-overlay-body"><p><strong id="wf-delete-node-name">${escapeHtml(nodeName(selectedNode()))}</strong> 노드를 삭제할까요?</p><p class="hint">연결된 선도 함께 삭제됩니다. 초안을 저장하기 전까지 변경을 되돌릴 수 있습니다.</p><div class="dialog-actions"><button type="button" data-wf-action="close-overlay">취소</button><button type="button" class="danger" data-wf-action="delete-node">노드 삭제</button></div></div></dialog>`);
    if (host && !$('#wf-run-all-dialog')) host.insertAdjacentHTML('beforeend', `<dialog id="wf-run-all-dialog" class="wf-overlay" aria-labelledby="wf-run-all-title">${runAllDialogHtml()}</dialog>`);
    const descriptions={save:'이 그래프 초안의 모든 연결을 검증해 새 버전으로 저장합니다. 장면 저장·실행·게시와는 별개입니다.',undo:'마지막 그래프 초안 편집을 되돌립니다. 서버 기록은 변경하지 않습니다.',redo:'되돌린 그래프 초안 편집을 다시 적용합니다. 제작 실행을 시작하지 않습니다.',fit:'노드 좌표를 바꾸지 않고 전체 그래프가 보이도록 확대·이동합니다.',layout:'연결 순서(가장 긴 경로)에 따라 노드를 열로 정리합니다. ID와 연결은 바꾸지 않고, 한 번에 실행 취소할 수 있으며 저장 전 실행에는 반영되지 않습니다.','open-add-node':'검색 팔레트로 노드를 추가합니다. 캔버스 빈 곳 더블클릭 또는 / 키로도 열 수 있고 같은 역할을 여러 번 쓸 수 있습니다. 최대 128개.','open-blueprint':'주제로 규칙 기반 구성안을 제안받아 미리 봅니다. 열거나 미리 보는 것만으로는 저장·실행·견적·생성을 하지 않으며, 적용해도 저장은 직접 해야 합니다.','open-workflow-settings':'프로젝트 그래프 이름과 저장 전 설정을 확인합니다.','open-tools':'선택한 노드의 설정·실행 결과·변경 기록을 확인합니다.','open-results':'선택한 노드의 실행 당시 입력과 실제 출력을 확인합니다. 새 실행을 요청하지 않습니다.','open-stage-overlay':'정확한 선택 노드의 선행 조건을 확인합니다. 실행은 별도 시작 버튼과 생성 비용 승인 후에만 요청합니다.','confirm-delete-node':'확인 후 선택 노드와 해당 연결을 초안에서 제거합니다. 마지막 노드 제거·자동 재연결·자동 저장은 하지 않습니다.'};
    host?.querySelectorAll('[data-wf-action]').forEach(control=>{if(!control.dataset.tooltip && descriptions[control.dataset.wfAction])control.dataset.tooltip=descriptions[control.dataset.wfAction];});
    drawMinimap();
  }
  function updateOverlayUi() {
    const stage=$('#wf-stage-dialog');
    if (stage) {
      const focused=document.activeElement, focusAction=focused?.dataset?.wfAction;
      const template=document.createElement('template'); template.innerHTML=stageDialogHtml();
      const nextStatus=template.content.querySelector('#wf-stage-status'),status=stage.querySelector('#wf-stage-status');
      if (status && nextStatus) { status.dataset.stageState=nextStatus.dataset.stageState; status.innerHTML=nextStatus.innerHTML; }
      const nextStart=template.content.querySelector('#wf-stage-start'),start=stage.querySelector('#wf-stage-start');
      if (start && nextStart) { start.disabled=nextStart.disabled; start.textContent=nextStart.textContent; }
      const actions=stage.querySelector('.dialog-actions'),nextResume=template.content.querySelector('[data-wf-action="resume-stage"]'),resume=stage.querySelector('[data-wf-action="resume-stage"]');
      if (actions && nextResume && !resume) actions.append(nextResume);
      if (resume && nextResume) { resume.disabled=nextResume.disabled; resume.textContent=nextResume.textContent; }
      if (resume && !nextResume) resume.remove();
      if (focused && !focused.isConnected) (stage.querySelector(`[data-wf-action="${focusAction || 'close-overlay'}"]`) || stage.querySelector('[data-wf-action="close-overlay"]'))?.focus({preventScroll:true});
    }
    const replacePanel=(panel,html)=>{
      if (!panel) return;
      const focused=panel.contains(document.activeElement) ? document.activeElement : null;
      const signature=focused ? {action:focused.dataset?.wfAction,id:focused.dataset?.id,run:focused.dataset?.run} : null;
      panel.innerHTML=html;
      if (focused?.isConnected || !signature?.action) return;
      const replacement=[...panel.querySelectorAll('[data-wf-action]')].find(element=>element.dataset.wfAction===signature.action && (!signature.id || element.dataset.id===signature.id) && (!signature.run || element.dataset.run===signature.run));
      replacement?.focus({preventScroll:true});
    };
    replacePanel($('#wf-overlay-results-runs'),runsHtml());
    replacePanel($('#wf-overlay-result-inspector'),selectedNode()?nodeResultsHtml(selectedNode(),'wf-results-run'):'<p class="hint">캔버스에서 노드를 선택하세요.</p>');
  }

  function connectionsHtml(nodeId=null) {
    return workflow.edges.filter(edge=>!nodeId || edge.source===nodeId || edge.target===nodeId).map(edge=>{
      const source=workflow.nodes.find(node=>node.id===edge.source),target=workflow.nodes.find(node=>node.id===edge.target),label=`${nodeName(source)} [${edge.source}] → ${nodeName(target)} [${edge.target}]`;
      return `<div data-edge-id="${escapeHtml(edge.id)}"><span>${nodeId?(edge.target===nodeId?'입력 · ':'출력 · '):''}${escapeHtml(label)}</span><button class="icon-btn quiet danger" type="button" data-wf-action="delete-edge" data-id="${escapeHtml(edge.id)}" aria-label="${escapeHtml(label)} 연결 제거" data-tooltip="정확한 연결 ${escapeHtml(edge.id)}만 초안에서 제거합니다. 자동 재연결·저장하지 않으며 단절된 초안은 저장할 수 없습니다.">×</button></div>`;
    }).join('') || '<p class="hint">연결이 없습니다.</p>';
  }

  function runsHtml() {
    if (!runs.length) return '<div class="panel-body hint">실행하면 각 노드의 상태와 결과가 이곳에 남습니다. 그래프의 기록용 연결이 아니라 실제 서버 작업을 실행합니다.</div>';
    const visible = runs.slice(0, recentRunsExpanded ? 10 : 3);
    const diffRow = (run, entry) => {
      const node = run.workflowSnapshot?.nodes.find(item => item.id === entry.nodeId);
      const stateLabel = entry.state === 'added' ? '새로 생성됨' : entry.state === 'removed' ? '결과 없음' : '변경됨';
      const fields = entry.changes.map(change => `<span class="wf-run-diff-field">${escapeHtml(change.label)} ${escapeHtml(displayValue(change.before))} → ${escapeHtml(displayValue(change.after))}</span>`).join('');
      return `<button type="button" class="quiet wf-run-diff-row" data-wf-action="inspect-run-node" data-id="${escapeHtml(entry.nodeId)}" data-run="${escapeHtml(run.id)}"><strong>${escapeHtml(nodeName(node || { type: entry.type }))}</strong> <span class="hint">${stateLabel}</span>${fields}</button>`;
    };
    const rows = visible.map((run, index) => {
      const summary = summarizeRun(run, runs[index + 1]);
      const changedRows = summary.changed.slice(0, 6).map(entry => diffRow(run, entry)).join('');
      const overflowCount = Math.max(0, summary.changed.length - 6);
      const badgeClass = run.status === 'awaiting_review' ? 'lime' : run.status === 'failed' ? 'coral' : '';
      const extra = [summary.counts.failed ? `실패 ${summary.counts.failed}` : '', summary.counts.blocked ? `보류 ${summary.counts.blocked}` : ''].filter(Boolean).join(' · ');
      return `<article class="wf-run wf-recent-run ${activeRun()?.id === run.id ? 'selected' : ''}" data-testid="wf-recent-run"><div class="row between"><button class="quiet" data-wf-action="select-run" data-id="${escapeHtml(run.id)}"><span class="badge ${badgeClass}">${escapeHtml(STATUS[run.status] || run.status)}</span> <span class="hint">${stamp(run.createdAt)} · 워크플로우 v${run.workflowVersion} · 에피소드 v${run.episodeVersion} · ${escapeHtml(summary.trigger)}</span></button>${LIVE.has(run.status) ? `<button class="small danger" data-wf-action="cancel-run" data-id="${escapeHtml(run.id)}">실행 취소</button>` : ''}</div><p class="wf-run-counts hint">실행 ${summary.counts.ran} · 재사용 ${summary.counts.reused} · 유지 ${summary.counts.kept} · 건너뜀 ${summary.counts.skipped}${extra ? ` · ${extra}` : ''}</p><div class="wf-run-diff" data-testid="wf-run-diff">${changedRows}${overflowCount > 0 ? `<p class="hint wf-run-diff-overflow">외 ${overflowCount}개 노드 변경</p>` : ''}${summary.untouched > 0 ? `<p class="hint wf-run-diff-rest">변경 없는 노드 ${summary.untouched}개</p>` : ''}</div>${run.error ? `<p class="danger">${escapeHtml(run.error)}</p>` : ''}${outputLinks(run)}</article>`;
    }).join('');
    const more = !recentRunsExpanded && runs.length > 3 ? `<button type="button" class="small quiet" data-wf-action="recent-runs-more">이전 실행 더 보기</button>` : '';
    return `<div class="wf-recent-runs">${rows}${more}</div>`;
  }

  function outputLinks(run) {
    const urls=[];
    for (const node of run.nodeRuns || []) { const output=node.output; if (output && typeof output==='object') { const url=output.outputUrl || output.job?.outputUrl; if (typeof url==='string' && /^\/api\/exports\/[a-zA-Z0-9_-]+\.mp4$/.test(url)) urls.push(url); } }
    const unique=[...new Set(urls)];
    if (!unique.length) return '';
    return `<span class="wf-output-links">${unique.map((url,index)=>`<a href="${escapeHtml(url)}" download>완성 MP4${unique.length>1?` ${index+1}`:''} 다운로드 ↓</a>`).join('')}</span>`;
  }

  function renderedOutput(run) {
    const {renderNodeId}=reviewContext(run);
    const output=renderNodeId?run?.nodeRuns?.find(node=>node.nodeId===renderNodeId)?.output:null;
    const url=output?.outputUrl || output?.job?.outputUrl;
    return typeof url==='string' && /^\/api\/exports\/[a-zA-Z0-9_-]+\.mp4$/.test(url) ? {url,output} : null;
  }

  function reviewKey() {
    const run=activeRun();
    const current=getEpisodes().find(item=>item.id===run?.episodeId);
    return JSON.stringify([run?.id,run?.status,run?.reviews,reviewContext(run),current?.version,hasEpisodeChanges?.(run?.episodeId),dirty,pending]);
  }

  function reviewHtml() {
    const run=activeRun();
    const media=renderedOutput(run);
    if (!run || !media) return '';
    const current=getEpisodes().find(item=>item.id===run.episodeId);
    const version=run.episodeVersion ?? media.output.episodeVersion;
    const stale=!current || current.version!==version;
    const unsaved=hasEpisodeChanges?.(run.episodeId);
    const canReview=Boolean(reviewContext(run).reviewNodeId) && run.status==='awaiting_review' && !stale && !unsaved && !dirty && !pending;
    const {reviewNodeId}=reviewContext(run);
    const decision=reviewNodeId?run.reviews?.[reviewNodeId]:null;
    const notesKey=`${run.id}:${reviewNodeId}`;
    return `<section class="panel section-spacer wf-review-panel" data-testid="render-review"><div class="panel-header"><div><span class="eyebrow">FINAL CUT · HUMAN REVIEW</span><h2>완성 영상 검토</h2></div><span class="badge ${run.status==='approved'?'lime':''}">${escapeHtml(STATUS[run.status] || run.status)}</span></div><div class="wf-review-grid"><div class="wf-review-screen"><video controls playsinline preload="metadata" src="${escapeHtml(media.url)}" aria-label="검토할 렌더 영상" data-testid="review-video"></video><a href="${escapeHtml(media.url)}" download>검토 영상 MP4 다운로드 ↓</a></div><div class="wf-review-details"><h3>${escapeHtml(current?.title || run.episodeId)}</h3><dl class="wf-review-facts"><div><dt>렌더 에피소드 버전</dt><dd>v${escapeHtml(version)}</dd></div><div><dt>현재 저장 버전</dt><dd>${current ? `v${Number(current.version)}` : '확인할 수 없음'}</dd></div><div><dt>워크플로우 버전</dt><dd>v${Number(run.workflowVersion)}</dd></div></dl>${stale ? '<p class="wf-review-warning" role="status">렌더 이후 에피소드가 변경되었습니다. 현재 편집본으로 워크플로우를 다시 실행한 뒤 검토하세요.</p>' : ''}${unsaved ? '<p class="wf-review-warning">이 에피소드에 저장하지 않은 편집이 있습니다. 먼저 편집을 저장하고 새 렌더를 검토하세요.</p>' : ''}${decision ? `<div class="wf-review-decision"><span class="eyebrow">RECORDED DECISION</span><h3>${escapeHtml(STATUS[decision.decision] || decision.decision)} · v${Number(decision.episodeVersion)}</h3><p>${escapeHtml(decision.notes || '검토 메모 없음')}</p><span class="hint">${stamp(decision.reviewedAt)}</span><details><summary>검토 파일 식별 정보</summary><p>작업 ${escapeHtml(decision.jobId)}</p><code>SHA-256 ${escapeHtml(decision.sha256)}</code></details></div>` : `<label for="wf-review-notes">검토 메모<textarea id="wf-review-notes" data-review-notes="${escapeHtml(notesKey)}" maxlength="4000" rows="4" placeholder="자막, 음성, 장면 길이와 수정할 점을 기록하세요." ${run.status!=='awaiting_review'?'disabled':''}>${escapeHtml(reviewNotes.get(notesKey) || '')}</textarea></label><div class="wf-review-actions"><button class="primary" data-wf-action="review-approve" data-testid="review-approve" ${!canReview?'disabled':''}>이 영상 승인</button><button data-wf-action="review-changes" data-testid="review-changes" ${!canReview?'disabled':''}>수정 요청</button></div>`}<p class="hint">승인 기록은 위 렌더 파일과 에피소드 버전에 연결됩니다. 승인해도 채널에 게시되지 않습니다.</p></div></div></section>`;
  }

  function refreshReview() {
    const target=$('#wf-review');
    const key=reviewKey();
    if (target && reviewSignature!==key) {
      target.innerHTML=reviewHtml();
      reviewSignature=key;
    }
  }

  async function recordReview(decision) {
    const run=activeRun(),{reviewNodeId,renderNodeId}=reviewContext(run),epoch=contextEpoch,targetId=workflow?.id,targetEpisodeId=episodeId;
    if(!run||!reviewNodeId||!renderNodeId||dirty||run.status!=='awaiting_review')throw new Error('초안을 저장하고 검토할 정확한 노드와 렌더 후보를 선택하세요.');
    const runId=run.id,version=run.episodeVersion,notesKey=`${runId}:${reviewNodeId}`,notes=reviewNotes.get(notesKey) || '';
    await onRunUpdated?.();
    if(epoch!==contextEpoch)throw new Error('프로젝트가 변경되었습니다.');
    const current=liveEpisode(targetEpisodeId);
    if(!current||current.version!==version||hasEpisodeChanges?.(targetEpisodeId))throw new Error('현재 버전으로 다시 렌더링하세요. 기존 초안은 보존됩니다.');
    try {
      const result=await post(`/api/workflows/${targetId}/runs/${runId}/review`,{reviewNodeId,decision,notes,expectedEpisodeVersion:version});
      if(epoch!==contextEpoch)return;
      runs=runs.map(item=>item.id===result.id?result:item);reviewNotes.delete(notesKey);toast('선택한 렌더 후보에 검토 결정을 기록했습니다.');
    }catch(error){if(epoch===contextEpoch&&error.status===409){await loadRuns();throw new Error('검토 대상이 변경되었습니다. 현재 버전과 노드를 확인하세요.');}throw error;}
  }

  function syncActiveSectionNav(targetHref=activeSection) {
    activeSection = targetHref;
    const matchHref = targetHref === '#wf-agent-flow' ? '#workflow-canvas' : targetHref;
    host?.querySelectorAll('.wf-section-nav [data-wf-section]').forEach(link => {
      const active = link.getAttribute('href') === matchHref;
      link.classList.toggle('is-active', active);
      if (active) link.setAttribute('aria-current', 'location');
      else link.removeAttribute('aria-current');
    });
  }
  function scheduleScrollSpy() {
    if (scrollSpyRaf || !host?.isConnected || !workflow) return;
    scrollSpyRaf = requestAnimationFrame(() => {
      scrollSpyRaf = 0;
      if (!host?.isConnected || !workflow) return;
      const designTarget = viewMode === 'flow' ? $('#wf-agent-flow') : $('#workflow-canvas');
      const candidates = [
        ['#workflow-canvas', designTarget],
        ['#wf-workflow-history', $('#wf-workflow-history')],
        ['#wf-review', $('#wf-review')],
        ['#wf-run-history', $('#wf-run-history')],
      ].filter(([, el]) => el && !el.hidden && el.getClientRects().length > 0);
      if (!candidates.length) return;
      let current = candidates[0][0];
      for (const [href, el] of candidates) {
        if (el.getBoundingClientRect().top <= 180) current = href;
      }
      if (current !== activeSection) syncActiveSectionNav(current);
    });
  }

  function paint() {
    if (!host?.isConnected) return;
    contextMenu?.close();
    const focused=document.activeElement,focusedNodeId=focused?.closest?.('.wf-node')?.dataset.nodeId,focusedAction=focused?.dataset?.wfAction,canvasFocused=focused?.id==='workflow-canvas',zoomAction=focused?.closest?.('.wf-zoom')?focusedAction:null;
    const flowStepFocused=focused?.closest?.('.wf-flow-step')?.dataset?.flowNodeId || '';
    const openDialogs=[...host.querySelectorAll('dialog[open]')].map(dialog=>dialog.id);
    if (openDialogs.includes('wf-rollup-dialog')) { rollupPreview=null; openDialogs.splice(openDialogs.indexOf('wf-rollup-dialog'),1); toast('작업 상태가 바뀌어 템플릿 미리보기를 닫았습니다. 다시 확인하세요.',true); }
    const openDisclosures=[...host.querySelectorAll('details[open]')].map(details=>details.id).filter(Boolean);
    host.innerHTML=shell();
    ensureAuxiliaryUi();
    syncMutationControls();
    observeCanvas();
    openDisclosures.forEach(id=>{const details=$(`#${id}`);if(details)details.open=true;});
    openDialogs.forEach(id=>{const dialog=$(`#${id}`);if(dialog && !dialog.open) try{dialog.showModal();}catch{} });
    if(focused?.id && ['wf-add-search','wf-add-label','wf-blueprint-topic','wf-blueprint-style'].includes(focused.id))$(`#${focused.id}`)?.focus({preventScroll:true});
    if(zoomAction && !openDialogs.length)$(`.wf-zoom [data-wf-action="${zoomAction}"]`)?.focus({preventScroll:true});
    reviewSignature=reviewKey();
    updateSummary();
    if (workflow) {
      const canvas=$('#workflow-canvas'),layout=fitWorkflowCanvas(workflow.nodes,canvas?.clientWidth || 0,canvas?.clientHeight || 0);
      if (layout) {
        const nextLayout=layout.layout || 'canvas';if(canvas.dataset.layout!==nextLayout)canvas.dataset.layout=nextLayout;
        syncStackedNodeOrder(nextLayout);
        const hint=$('#wf-connect-hint');if(hint){const nextHint=workflowCanvasHintText(layout.layout);if(hint.textContent!==nextHint)hint.textContent=nextHint;}
      }
      if (needsFit && viewMode === 'canvas') { fit(); needsFit=false; } else transform();
      drawEdges();drawMinimap();
      if (viewMode === 'flow' && activeRun()?.id && activeRun().id !== traceRunId && !traceLoading) loadRunTrace(activeRun().id);
    }
    infoTooltips?.refresh();
    if(!openDialogs.length && !focused?.isConnected){
      if(viewMode==='flow' && flowStepFocused) (flowControl(flowStepFocused,focusedAction) || flowControl(flowStepFocused,'node-tools') || $('#wf-agent-flow'))?.focus({preventScroll:true});
      else if(focusedNodeId)(nodeControl(focusedNodeId,focusedAction) || nodeControl(selected,'select-node'))?.focus({preventScroll:true});
      else if(canvasFocused)$('#workflow-canvas')?.focus({preventScroll:true});
    }
    // Must run LAST in paint(): see reresolveOverlayTrigger's own comment for why.
    reresolveOverlayTrigger();
  }

  function updateSummary() {
    const status=$('#wf-save-status');
    if (status) { status.textContent=saving?'저장 중…':dirty?'● 저장되지 않은 변경':workflow?.id?`✓ 버전 ${workflow.version} · 저장됨`:'워크플로우 없음'; status.className=dirty?'unsaved':workflow?.id?'saved':'hint'; }
    const focus=$('#wf-focused-node'),node=selectedNode();
    if (focus) {
      focus.querySelector('[data-focused-name]').textContent=node ? nodeCardName(node) : '선택된 노드 없음';
      focus.querySelector('[data-focused-id]').textContent=node ? `노드 ID · ${node.id}` : '캔버스에서 노드를 선택하세요.';
      const record=node && activeRun()?.nodeRuns?.find(item=>item.nodeId===node.id);
      const provenance=resultProvenance(record);
      focus.querySelector('[data-focused-status]').textContent=node ? `${nodeCardState(node).label}${provenance?` · ${provenance}`:''}` : '캔버스에서 노드를 선택하세요.';
      focus.querySelectorAll('[data-wf-action]').forEach(button=>{button.disabled=!node;button.dataset.id=node?.id || '';});
    }
    const rollupConfirm=$('[data-wf-action="rollup-confirm"]');
    if (rollupConfirm) rollupConfirm.disabled=!rollupPreview || !$('#wf-rollup-reviewed')?.checked || dirty || saving || pending || !canMutate() || contextEpoch!==rollupPreview.epoch || revision!==rollupPreview.revision || workflow?.id!==rollupPreview.workflowId;
    if ($('[data-wf-action="undo"]')) $('[data-wf-action="undo"]').disabled=Boolean(mutationReason()) || !drafts.canUndo || saving || pending;
    if ($('[data-wf-action="redo"]')) $('[data-wf-action="redo"]').disabled=Boolean(mutationReason()) || !drafts.canRedo || saving || pending;
    if ($('[data-wf-action="save"]')) $('[data-wf-action="save"]').disabled=Boolean(mutationReason()) || saving || !workflow || (!dirty && Boolean(workflow.id));
    const errors=workflowErrors(workflow);
    const validation=$('#wf-validation');
    if (validation) { validation.textContent=errors.length?errors.join(' '):'✓ 실행 가능한 연결입니다. 저장 후 선택한 에피소드에서 실행하세요.'; validation.className=`wf-validation ${errors.length?'invalid':'valid'}`; }
    const badge=$('#wf-node-type');
    if (badge) badge.textContent=selectedNode()?.type?.toUpperCase() || 'SELECT';
    if ($('#wf-history')) $('#wf-history').innerHTML=historyHtml();
    syncMutationControls();
    reresolveOverlayTrigger();
  }

  function updateExecution() {
    if (!host?.isConnected) return;
    const run=activeRun();
    updateSummary();
    host.querySelectorAll('[data-status-node]').forEach(element=>{
      const nodeId=element.dataset.statusNode;
      const record=run?.nodeRuns?.find(node=>node.nodeId===nodeId);
      const cardState=nodeRunState(record,isNodeSkipped(nodeId));
      // One visible badge per card: the precedence label, never the raw run status (which reads 건너뜀 for merely-unselected nodes).
      if(element.textContent!==cardState.label)element.textContent=cardState.label;
      const nextClassName=`badge wf-state-badge wf-node-status ${record?.status || 'idle'}`;if(element.className!==nextClassName)element.className=nextClassName;
      const article=element.closest('.wf-node');
      if(article) {
        if(article.dataset.nodeState!==cardState.state)article.dataset.nodeState=cardState.state;
        article.classList.toggle('is-skipped',cardState.state==='skipped');
        const actorRow=article.querySelector('.wf-node-actor-row');
        if(actorRow) {
          const duration=formatDurationMs(record);
          let durationEl=actorRow.querySelector('.wf-node-duration');
          if(duration) {
            if(!durationEl){durationEl=document.createElement('span');durationEl.className='wf-node-duration';actorRow.appendChild(durationEl);}
            if(durationEl.textContent!==duration)durationEl.textContent=duration;
          } else if(durationEl) durationEl.remove();
        }
        const handoffEl=article.querySelector('[data-handoff-node]');
        const nodeObj=workflow?.nodes?.find(item=>item.id===nodeId);
        if(handoffEl && nodeObj) {
          const nextHandoff=nodeHandoffSummary(nodeObj, run);
          if(handoffEl.textContent!==nextHandoff)handoffEl.textContent=nextHandoff;
        }
      }
    });
    if(viewMode==='flow') {
      refreshFlowView();
      if(run?.id && (run.id!==traceRunId || LIVE.has(run.status))) loadRunTrace(run.id);
      else if(!run?.id && traceRunId) loadRunTrace(null);
    }
    drawEdges();
    if ($('#wf-recent-runs')) $('#wf-recent-runs').innerHTML=runsHtml();
    updateOverlayUi();
    if (inspectorTab==='results' && !$('#wf-overlay-inspector')?.contains(document.activeElement)) refreshInspector();
    refreshReview();
    const runButton=$('[data-wf-action="run"]');
    if (runButton) runButton.disabled=Boolean(mutationReason()) || !workflow || pending || running() || !episodeId;
    refreshDialogConfirmation();
    drawMinimap();
    syncMutationControls();
  }

  function drawEdges() {
    const svg=$('#wf-edges');
    if (!svg || !workflow) return;
    const run=activeRun();
    const paths=workflow.edges.map(edge=>{
      const source=workflow.nodes.find(node=>node.id===edge.source), target=workflow.nodes.find(node=>node.id===edge.target);
      if (!source || !target) return '';
      const x1=source.x+WIDTH,y1=source.y+HEIGHT-21,x2=target.x,y2=target.y+HEIGHT-21;
      const bend=Math.max(65,Math.abs(x2-x1)*0.45);
      // Route row-wrap connections through the gutter, inside the fit margin.
      const wrapsRow=x2<x1 && target.y>=source.y+HEIGHT+30;
      const laneY=(source.y+HEIGHT+target.y)/2;
      const path=wrapsRow
        ? `M ${x1} ${y1} C ${x1+24} ${y1}, ${x1+24} ${laneY}, ${x1+24} ${laneY} L ${x2-24} ${laneY} C ${x2-24} ${laneY}, ${x2-24} ${y2}, ${x2} ${y2}`
        : `M ${x1} ${y1} C ${x1+bend} ${y1}, ${x2-bend} ${y2}, ${x2} ${y2}`;
      const handoff=resolveEdgeHandoff(edge, run);
      const classes=[selected===source.id || selected===target.id?'selected':'', `is-${handoff.status}`].filter(Boolean).join(' ');
      return `<path d="${path}" data-edge-id="${escapeHtml(edge.id)}" data-source="${escapeHtml(edge.source)}" data-target="${escapeHtml(edge.target)}" class="${classes}"/>`;
    }).join('');
    const draft=svg.querySelector('#wf-edge-draft')?.outerHTML || '';
    svg.innerHTML=paths+draft;
  }
  function transform() {
    const world=$('#wf-world');
    if (world) world.style.transform=`translate(${pan.x}px, ${pan.y}px) scale(${scale})`;
    const label=$('#wf-zoom-value');
    if (label) label.textContent=`${Math.round(scale*100)}%`;
    drawMinimap();
  }

  function observeCanvas() {
    if (typeof ResizeObserver!=='function') return;
    canvasObserver ||= new ResizeObserver(()=>{
      if (resizeRaf || !workflow?.nodes.length) return;
      resizeRaf=requestAnimationFrame(()=>{
        resizeRaf=0;
        const canvas=$('#workflow-canvas');
        if (!canvas || canvas.hidden || !canvas.clientWidth || !workflow?.nodes.length) return;
        const fitted=fitWorkflowCanvas(workflow.nodes,canvas.clientWidth,canvas.clientHeight);
        if (!fitted) return;
        const prevLayout=canvas.dataset.layout;
        const nextLayout=fitted.layout || 'canvas';
        if (prevLayout!==nextLayout) {
          canvas.dataset.layout=nextLayout;
          syncStackedNodeOrder(nextLayout);
        }
        const hint=$('#wf-connect-hint');
        if (hint) {
          const nextHint=workflowCanvasHintText(fitted.layout);
          if (hint.textContent!==nextHint) hint.textContent=nextHint;
        }
        if (nextLayout==='stacked') {
          if (prevLayout!=='stacked') { scale=1; pan={x:0,y:0}; transform(); }
        } else if (autoFit) {
          fit();
        } else {
          drawMinimap();
        }
      });
    });
    const canvas=$('#workflow-canvas');
    if (canvas && canvas!==observedCanvas) {
      if (observedCanvas) canvasObserver.unobserve(observedCanvas);
      observedCanvas=canvas;
      canvasObserver.observe(canvas);
    }
  }

  function fit() {
    const canvas=$('#workflow-canvas');
    if (!canvas || !workflow?.nodes.length) return;
    const fitted=fitWorkflowCanvas(workflow.nodes,canvas.clientWidth,canvas.clientHeight);
    if (!fitted) return;
    const nextLayout=fitted.layout || 'canvas';
    if(canvas.dataset.layout!==nextLayout) {
      canvas.dataset.layout=nextLayout;
      syncStackedNodeOrder(nextLayout);
    }
    const hint=$('#wf-connect-hint');if(hint){const nextHint=workflowCanvasHintText(fitted.layout);if(hint.textContent!==nextHint)hint.textContent=nextHint;}
    scale=fitted.scale;
    pan=fitted.pan;
    autoFit=true;
    transform();
  }

  function revealNode(node) {
    const canvas=$('#workflow-canvas');
    if (!canvas || !canvas.clientWidth || !canvas.clientHeight) return;
    if (canvas.dataset.layout==='stacked') {canvas.querySelector(`[data-node-id="${CSS.escape(node.id)}"]`)?.scrollIntoView({block:'nearest',inline:'nearest'});return;}
    const x=node.x*scale+pan.x,y=node.y*scale+pan.y;
    const dx=Math.max(0,Math.min(x,canvas.clientWidth-WIDTH*scale))-x;
    const dy=Math.max(0,Math.min(y,canvas.clientHeight-HEIGHT*scale))-y;
    if (dx || dy) { pan={x:pan.x+dx,y:pan.y+dy};autoFit=false;transform(); }
  }

  function zoom(factor,point) {
    const canvas=$('#workflow-canvas');
    if (!canvas) return;
    const anchor=point || {x:canvas.clientWidth/2,y:canvas.clientHeight/2};
    const previous=scale;
    scale=Math.max(0.0001,Math.min(2,scale*factor));
    pan={x:anchor.x-(anchor.x-pan.x)*scale/previous,y:anchor.y-(anchor.y-pan.y)*scale/previous};
    autoFit=false;
    transform();
  }

  function selectNode(nodeId) {
    if (!host?.isConnected || !workflow?.nodes.some(node=>node.id===nodeId)) return;
    if (selected===nodeId) return;
    drafts.closeGroup();
    selected=nodeId;
    host.querySelectorAll('.wf-node').forEach(element=>element.classList.toggle('selected',element.dataset.nodeId===nodeId));
    host.querySelectorAll('.wf-flow-step').forEach(element=>element.classList.toggle('selected',element.dataset.flowNodeId===nodeId));
    refreshInspector();
    updateSummary();
    refreshReview();
    updateOverlayUi();
    drawEdges();
    
    const jobId=activeRun()?.nodeRuns?.find(node=>node.nodeId===selected)?.output?.generationJobId;if(jobId && inspectorTab==='results')loadGenerationJob(jobId);
  }

  function connect(source,target,{group=null,repaint=true}={}) {
    if(mutationReason())throw new Error(mutationReason());
    if (source===target) throw new Error('노드를 자기 자신에 연결할 수 없습니다.');
    const first=workflow.nodes.find(node=>node.id===source),second=workflow.nodes.find(node=>node.id===target);
    if (!first || !second) throw new Error('연결할 두 노드를 선택하세요.');
    if(workflow.edges.length>=256)throw new Error('연결은 256개까지 사용할 수 있습니다.');
    if(graphOrder(workflow.nodes,[...workflow.edges,{source,target}]).length!==workflow.nodes.length)throw new Error('순환 연결은 실행할 수 없습니다.');
    if (workflow.edges.some(edge=>edge.source===source&&edge.target===target)) throw new Error('이미 연결된 노드입니다.');
    workflow.edges.push({id:newId(),source,target});
    connecting=null;
    changed(group);
    if(repaint)paint();
  }

  // Single run path (contract 2.3): every entry point (run-node, run-all, stage overlay,
  // prepare-generation-source) asks the server "what would this run?" via POST /plan, then
  // posts the SAME execution intent to /run. No client-built selectedStages/startStage/resumeRunId.
  async function requestPlan(execution) {
    if (!episodeId) throw new Error('실행할 에피소드를 선택하세요.');
    const epoch=contextEpoch,targetEpisodeId=episodeId;
    await beforeRun?.(targetEpisodeId);
    if(epoch!==contextEpoch)throw new Error('프로젝트가 변경되었습니다.');
    await save();
    if(epoch!==contextEpoch)throw new Error('프로젝트가 변경되었습니다.');
    const targetId=workflow.id,workflowVersion=workflow.version,episodeVersion=liveEpisode(targetEpisodeId)?.version;
    const plan=await post(`/api/workflows/${targetId}/plan`,{episodeId:targetEpisodeId,execution,expectedWorkflowVersion:workflowVersion,expectedEpisodeVersion:episodeVersion});
    if(epoch!==contextEpoch)throw new Error('프로젝트가 변경되었습니다.');
    return {plan,epoch,targetId,targetEpisodeId,workflowVersion,episodeVersion};
  }
  // Act on an already-fetched plan: route a generate-node run through the existing paid-generation
  // consent dialog, or post straight to /run for everything else. `opener` (U9) is remembered so
  // Cancel/Escape on whichever dialog this opens restores focus to the control that triggered it.
  async function runFromPlan(execution,{plan,epoch,targetId,targetEpisodeId,workflowVersion,episodeVersion},opener=null) {
    if (plan.blocked) throw new Error(plan.blocked.message);
    if (plan.nothingToRun) throw new Error('실행할 노드가 없습니다. 완료된 결과를 유지합니다.');
    // U5: the plan's pinned versions may be stale if a decision dialog sat open a while.
    if (workflow?.id!==targetId || workflow.version!==workflowVersion || liveEpisode(targetEpisodeId)?.version!==episodeVersion) {
      $('#wf-confirm-dialog')?.close();$('#wf-run-all-dialog')?.close();
      throw new Error('프로젝트가 바뀌었습니다. 다시 확인하세요.');
    }
    pendingPlan=plan;pendingExecution=execution;
    // Addendum 5C: a prepare-first plan (deferredStages.length) runs its free prefix straight
    // away, no consent dialog, even though the deferred generate node's own quote would set
    // requiresGeneration -- so this is checked BEFORE the requiresGeneration branch.
    const deferring=Boolean(plan.deferredStages?.length);
    if (plan.requiresGeneration && !deferring) {
      generationConsent=true;restoreVersion=null;generationConsentSnapshot=null;invalidateGenerationEstimate();
      rememberOverlay(opener);paint();$('#wf-confirm-dialog')?.showModal();return;
    }
    // Reaching here means no paid-generation consent is pending (deferring or a plain run) --
    // close a stale confirm dialog left open by an earlier plan on this same node (U3).
    $('#wf-confirm-dialog')?.close();generationConsent=false;generationConsentSnapshot=null;
    const result=await post(`/api/workflows/${targetId}/run`,{episodeId:targetEpisodeId,execution,expectedWorkflowVersion:workflowVersion,expectedEpisodeVersion:episodeVersion});
    if (epoch!==contextEpoch) return;
    const reused=plan.nodes.filter(node=>node.action==='reuse').length;
    pendingPlan=null;pendingExecution=null;invalidateGenerationEstimate();
    runs.unshift(result);selectedRunId=result.id;inspectorTab='results';paint();schedulePoll();
    toast(deferring ? `${plan.notice ? `${plan.notice} ` : ''}${plan.selectedStages.length}개 노드를 먼저 실행합니다.` : `${plan.selectedStages.length}개 노드를 실행합니다 (재사용 ${reused}개).`);
  }
  // run-node and stage overlay: plan then run in one step. prepare-generation-source has its
  // own extra branch (see the action() handler) and calls requestPlan/runFromPlan directly.
  async function executionRequest(execution,opener=null) {
    await runFromPlan(execution,await requestPlan(execution),opener);
  }
  // run-all additionally offers a keep/refresh/cancel decision when nodes are already complete.
  async function requestRunAll(refresh=false,opener=null) {
    const execution={mode:'all',refresh};
    const context=await requestPlan(execution);
    if (context.plan.blocked) throw new Error(context.plan.blocked.message);
    if (!refresh && context.plan.needsDecision) {
      runAllDialog={...context,opener};
      rememberOverlay(opener);paint();$('#wf-run-all-dialog')?.showModal();return;
    }
    await runFromPlan(execution,context,opener);
  }
  async function action(button,name=button?.dataset.wfAction,{point=null}={}) {
    if(!button)return;
    if(name==='blueprint-apply') {applyBlueprint();return;}
    if(mutatingActions.has(name) && mutationReason())throw new Error(mutationReason());
    if(name==='open-blueprint') {openBlueprint(button);return;}
    if(name==='blueprint-generate') {await generateBlueprint();return;}
    if(name==='blueprint-reset') {resetBlueprintResult();renderBlueprint();$('#wf-blueprint-generate')?.focus({preventScroll:true});return;}
    if(name==='quick-add' || name==='add-node') {quickAdd({openSettings:name==='add-node'});return;}
    if(name==='duplicate-node') {duplicateNode(button.dataset.id || selected);return;}
    if(name==='create-project-copy' && (!canMutate() || mutationBlockReason() || running()))throw new Error(mutationBlockReason() || (!canMutate()?'로그인이 필요하거나 변경할 수 없는 상태입니다.':'프로젝트 실행이 종료된 뒤 복사하세요.'));
    if (name==='select-node' || name==='minimap-select') { selectNode(button.dataset.id); return; }
    if(name==='node-menu') {openContextMenu({nodeId:button.dataset.id,anchor:button});return;}
    if(name==='canvas-menu') {openContextMenu({anchor:button});return;}
    if(name==='rollup-preview') {
      if (!canMutate() || !owns(workflow) || !saved?.id || !saved.templateId || dirty || saving || pending) throw new Error('저장된 프로젝트 그래프를 선택하고 저장되지 않은 변경을 먼저 처리하세요.');
      const epoch=contextEpoch, targetId=workflow.id, targetRevision=revision, templateId=saved.templateId, projectVersion=saved.version;
      const result=await api('/api/workflows');
      if(epoch!==contextEpoch || targetId!==workflow?.id || targetRevision!==revision || dirty || !owns(workflow)) throw new Error('프로젝트 또는 초안이 바뀌었습니다. 미리보기를 다시 여세요.');
      const list=Array.isArray(result)?result:result.workflows || [];
      const source=list.find(item=>item.id===targetId), template=list.find(item=>item.id===templateId && !item.episodeId && !item.channelId);
      if(!source || source.version!==projectVersion || source.templateId!==templateId || source.episodeId!==project.episodeId || source.channelId!==project.channelId || !template || !Number.isInteger(template.version)) throw new Error('저장된 프로젝트나 원본 템플릿이 변경되었습니다. 초안을 보존한 채 버전을 확인하세요.');
      const candidate=copy(source);
      for(const node of candidate.nodes || []) if(node.type==='publish' && node.config?.channelId===project.channelId) delete node.config.channelId;
      rollupPreview={epoch,revision:targetRevision,workflowId:targetId,workflowVersion:projectVersion,templateId,templateVersion:template.version};
      const body=$('#wf-rollup-body');
      body.innerHTML=`<p>저장된 프로젝트 v${escapeHtml(projectVersion)} → 원본 공용 템플릿 ${escapeHtml(template.name)} (${escapeHtml(templateId)}) v${escapeHtml(template.version)}의 새 버전</p><p class="hint">프로젝트의 저장된 노드·연결을 반영합니다. 이 프로젝트의 게시 채널 ID는 제외되며, 다른 프로젝트·기존 실행·승인·버전 기록은 변경하지 않습니다. 서버는 일부 위험한 설정을 거부하지만 자유 텍스트의 개인 정보나 비밀을 모두 탐지하지 못합니다. 아래 전체 후보를 직접 확인하세요. 미리보기는 최종 서버 검증이 아닙니다.</p>${changesHtml(workflowChanges(template,candidate),escapeHtml,'현재 템플릿','저장된 프로젝트 후보')}<h3>공유할 전체 그래프 후보</h3><pre class="wf-rollup-json">${escapeHtml(JSON.stringify({name:candidate.name,nodes:candidate.nodes,edges:candidate.edges},null,2))}</pre><label><input type="checkbox" id="wf-rollup-reviewed"> 전체 후보의 지시문·메모·설정과 연결을 확인했으며 공유해도 됩니다.</label>`;
      rememberOverlay(button); updateSummary(); $('#wf-rollup-dialog').showModal(); return;
    }
    if(name==='scene-editor') {
      const node=workflow?.nodes.find(item=>item.id===button.dataset.id);
      if(!node || !owns(workflow) || !onOpenSceneEditor)throw new Error('프로젝트의 정확한 노드를 선택하세요.');
      selectNode(node.id);
      const config=node.config || {};
      contextMenu?.close();host.querySelectorAll('dialog.wf-overlay[open]').forEach(dialog=>dialog.close());
      await onOpenSceneEditor({episodeId:project.episodeId,workflowId:workflow.id,nodeId:node.id,...(typeof config.sceneId==='string'&&config.sceneId?{sceneId:config.sceneId}:{}),...(typeof config.slotId==='string'&&config.slotId?{slotId:config.slotId}:{})});
      return;
    }
    if(name==='node-results' || name==='node-history') {
      if(!workflow.nodes.some(node=>node.id===button.dataset.id))return;
      selectNode(button.dataset.id);inspectorTab=name==='node-history'?'history':'results';
      host.querySelectorAll('.wf-inspector-tabs').forEach(tab=>tab.innerHTML=inspectorTabsHtml());
      refreshInspector();updateOverlayUi();rememberOverlay(button);
      const dialog=$(name==='node-history'?'#wf-tools-dialog':'#wf-results-dialog');if(dialog&&!dialog.open)dialog.showModal();return;
    }
    if (name==='node-tools') { selectNode(button.dataset.id); inspectorTab='settings';host.querySelectorAll('.wf-inspector-tabs').forEach(tab=>tab.innerHTML=inspectorTabsHtml());refreshInspector(); const dialog=$('#wf-tools-dialog'); rememberOverlay(button); if(dialog && !dialog.open)dialog.showModal(); return; }
    if (name==='open-add-node') {openQuickAdd({trigger:button,point});return;}
    if (name==='open-workflow-settings') { const dialog=$('#wf-workflow-dialog'); if(!dialog)return; const input=dialog.querySelector('#wf-workflow-name'); if(input)input.value=workflow?.name || ''; rememberOverlay(button); if(!dialog.open)dialog.showModal(); return; }
    if (name==='confirm-delete-node') { if(mutationReason())throw new Error(mutationReason());if(workflow.nodes.length<=1)throw new Error('마지막 노드는 제거할 수 없습니다. 최소 1개가 필요합니다.');const target=button.dataset.id || selected;if(!workflow.nodes.some(node=>node.id===target))return;selectNode(target);deleteNodeId=target;const dialog=$('#wf-delete-node-dialog');if(!dialog)return;syncMutationControls();rememberOverlay(button,target);if(!dialog.open)dialog.showModal();return; }
    if (name==='history-page') { const page=Number(button.dataset.page); if(Number.isSafeInteger(page) && page>0)await loadRunHistory({page}); return; }
    if (name==='recent-runs-more') { recentRunsExpanded=true; updateExecution(); return; }
    if (name==='history-versions-more') { historyVersionsExpanded=true; if($('#wf-history'))$('#wf-history').innerHTML=historyHtml(); return; }
    if (name==='refresh-run-history') { runHistoryQuery=''; const input=$('[data-run-history-search] input[name="q"]'); if(input)input.value=''; await loadRunHistory({page:1,query:''}); return; }
    if (name==='refresh-run-detail') { const record=[...host.querySelectorAll('.wf-history-record')].find(item=>item.dataset.runId===button.dataset.id); if(record){delete record.dataset.detailLoaded;await loadRunHistoryDetail(record);} return; }
    if (name==='set-view-mode') {
      const nextMode=button.dataset.viewMode==='flow'?'flow':'canvas';
      if(viewMode===nextMode)return;
      viewMode=nextMode;
      const canvas=$('#workflow-canvas'),flow=$('#wf-agent-flow');
      if(canvas)canvas.hidden=viewMode==='flow';
      if(flow)flow.hidden=viewMode!=='flow';
      host?.querySelectorAll('.wf-view-switch [data-wf-action="set-view-mode"]').forEach(btn=>{
        const active=btn.dataset.viewMode===viewMode;
        btn.classList.toggle('is-active',active);
        btn.setAttribute('aria-pressed',String(active));
      });
      if(viewMode==='flow') {
        refreshFlowView();
        const runId=activeRun()?.id;
        if(runId && runId!==traceRunId)loadRunTrace(runId);
      } else {
        fit();drawEdges();drawMinimap();
      }
      scheduleScrollSpy();
      return;
    }
    if (name==='splice-after') {
      const targetId=button.dataset.id || selected;
      if(!workflow?.nodes.some(node=>node.id===targetId))return;
      selectNode(targetId);
      openQuickAdd({trigger:button,afterNodeId:targetId});
      return;
    }
    if (name==='open-tools' || name==='open-results' || name==='open-stage-overlay') {
      if(button.dataset.id && workflow?.nodes.some(node=>node.id===button.dataset.id)) selectNode(button.dataset.id);
      const id=name==='open-tools'?'wf-tools-dialog':name==='open-results'?'wf-results-dialog':'wf-stage-dialog';
      const dialog=$(`#${id}`); if (!dialog) return; rememberOverlay(button); if (name==='open-results') inspectorTab='results';
      // Deliberately NOT awaited: the dialog must open immediately (stageInfo()'s own
      // 'checking'/blocked-disabled default covers the gap) rather than leave the user with no
      // dialog and no way to Escape/cancel while a slow or unresponsive server is still being
      // asked. checkPublishReadiness() patches the live DOM itself once a non-stale answer lands.
      if (name==='open-stage-overlay' && selectedNode()?.type==='publish') checkPublishReadiness(selectedNode());
      refreshInspector(); updateOverlayUi(); if (!dialog.open) dialog.showModal(); return;
    }
    if (name==='close-overlay') { button.closest('dialog')?.close(); return; }
    if (name==='inspector-tab') { inspectorTab=button.dataset.tab; drafts.closeGroup(); host.querySelectorAll('.wf-inspector-tabs').forEach(tab=>tab.innerHTML=inspectorTabsHtml()); refreshInspector();  return; }
    if (name==='undo' || name==='redo') { undoDraft(name==='redo'); return; }
    if (name==='history-version') {compareVersion=Number(button.dataset.version);if($('#wf-history'))$('#wf-history').innerHTML=historyHtml();if(inspectorTab==='history')refreshInspector();return;}
    if (name==='inspect-run-node') {selectedRunId=button.dataset.run;inspectorTab='results';selectNode(button.dataset.id);if($('.wf-inspector-tabs'))$('.wf-inspector-tabs').innerHTML=inspectorTabsHtml();updateExecution();rememberOverlay(button);const dialog=$('#wf-results-dialog');if(dialog&&!dialog.open)dialog.showModal();return;}
    if (name==='close-dialog') {$('#wf-confirm-dialog')?.close();restoreVersion=null;generationConsent=false;generationConsentSnapshot=null;pendingPlan=null;pendingExecution=null;generationTargetEpisode=null;generationEstimate=null;generationEstimateKey='';generationEstimateError='';generationEstimateAcknowledged=false;return;}
    if (name==='estimate-ack') {generationEstimateAcknowledged=Boolean(button.checked);refreshDialogConfirmation();return;}
    if (name==='output' || name==='input' || name==='connections') {
      const nodeId=button.dataset.id || selected;
      if(!workflow.nodes.some(node=>node.id===nodeId))return;
      selectNode(nodeId);connectionNodeId=nodeId;connecting=name==='output'?nodeId:null;
      const dialog=$('#wf-connect-dialog');if(!dialog)return;
      dialog.innerHTML=connectDialogHtml();
      const source=$('#wf-connect-source'),target=$('#wf-connect-target');
      if(source)source.value=name==='output'?nodeId:'';
      if(target)target.value=name==='input'?nodeId:'';
      rememberOverlay(button,nodeId);syncMutationControls();if(!dialog.open)dialog.showModal();return;
    }
    if (name==='zoom-in') { zoom(1.2); return; }
    if (name==='zoom-out') { zoom(1/1.2); return; }
    if (name==='fit') { fit(); return; }
    if (name==='select-run') { selectedRunId=button.dataset.id; updateExecution(); const jobId=activeRun()?.nodeRuns?.find(node=>node.nodeId===selected)?.output?.generationJobId;if(jobId && inspectorTab==='results')loadGenerationJob(jobId);return; }
    if (pending) return;
    pending=true;
    button.disabled=true;
    try {
      if(name==='rollup-confirm') {
        const preview=rollupPreview;
        if(!preview || !$('#wf-rollup-reviewed')?.checked || !canMutate() || !owns(workflow) || dirty || saving || preview.epoch!==contextEpoch || preview.revision!==revision || preview.workflowId!==workflow.id || preview.workflowVersion!==workflow.version || preview.templateId!==workflow.templateId) throw new Error('미리보기와 공유 내용을 다시 확인하세요. 대상 또는 초안이 바뀌었을 수 있습니다.');
        const result=await post(`/api/workflows/${encodeURIComponent(preview.workflowId)}/rollup`,{expectedWorkflowVersion:preview.workflowVersion,expectedTemplateVersion:preview.templateVersion});
        const index=workflows.findIndex(item=>item.id===preview.templateId);
        if(index>=0)workflows[index]=copy(result);
        if(preview.epoch===contextEpoch && preview.workflowId===workflow?.id) {rollupPreview=null;$('#wf-rollup-dialog')?.close();toast('원본 공용 템플릿에 새 버전을 만들었습니다. 프로젝트와 기존 기록은 유지됩니다.');}
        return;
      }
      if (name==='stage-start' || name==='resume-stage') {
        const info=stageInfo();
        if (!info.node || info.state==='blocked') throw new Error(info.text);
        await executionRequest({mode:'node',targetNodeId:info.node.id},button);
        return;
      }
      if(name==='create-project-copy') {
        if(!project?.episodeId||!project?.channelId||!workflow?.id||workflow.episodeId||workflow.channelId)throw new Error('공용 템플릿과 프로젝트를 선택하세요.');
        const epoch=contextEpoch,templateId=workflow.id,body={...project,expectedTemplateVersion:workflow.version};
        const result=await post(`/api/workflows/${templateId}/copies`,body);
        workflows.unshift(copy(result));
        if(epoch!==contextEpoch)return;
        stashGraph();selectGraph(result);projectSelections.set(projectKey(),result.id);await Promise.all([loadRuns(),loadVersions()]);paint();toast('독립된 프로젝트용 워크플로우 복사본을 만들었습니다.');
      }
      else if (name==='save') { await save(); paint(); toast('워크플로우를 저장했습니다.'); }
      else if(name==='new'||name==='preset-full-pipeline') {
        const graph=name==='new'?initialGraph():fullPipelineGraph(models[0]?.id || DEFAULT_GENERATION_MODEL);
        if(project) {
          if(!owns(workflow))throw new Error('프로젝트용 복사본을 먼저 만드세요.');
          workflow={...workflow,...graph};
        } else {stashGraph();selectGraph(graph);}
        selected=workflow.nodes[0].id;connecting=null;needsFit=true;changed('recipe');paint();
      }
      else if (name==='reload') { await load(true); paint(); }
      else if (name==='discard') { workflow=copy(saved || null);graphStashes.delete(stashKey()); selected=workflow?.nodes[0]?.id || null; dirty=false; connecting=null; needsFit=true; revision++;resetDrafts(); await Promise.all([loadRuns(),loadVersions()]); paint(); }
      else if (name==='delete-node') {
        const target=deleteNodeId;
        if(!target || !workflow.nodes.some(node=>node.id===target))throw new Error('제거할 노드를 다시 선택하세요.');
        if(workflow.nodes.length<=1)throw new Error('마지막 노드는 제거할 수 없습니다. 최소 1개가 필요합니다.');
        $('#wf-delete-node-dialog')?.close();
        const index=workflow.nodes.findIndex(node=>node.id===target);
        workflow.nodes=workflow.nodes.filter(node=>node.id!==target);workflow.edges=workflow.edges.filter(edge=>edge.source!==target&&edge.target!==target);
        selected=workflow.nodes[Math.min(index,workflow.nodes.length-1)].id;deleteNodeId=null;connecting=null;overlayNodeId=selected;changed();paint();
        const dialog=$('dialog[open]');if(dialog)(dialog.querySelector('input,button') || dialog).focus({preventScroll:true});else focusNode(selected);
        toast('노드와 해당 연결을 초안에서 제거했습니다. 자동 재연결·저장하지 않았습니다. 연결 검증 후 그래프를 저장하세요.');
      }
      else if (name==='delete-edge') {
        if(!workflow.edges.some(edge=>edge.id===button.dataset.id))throw new Error('제거할 연결을 찾을 수 없습니다.');
        workflow.edges=workflow.edges.filter(edge=>edge.id!==button.dataset.id);changed();paint();
        const dialog=$('#wf-connect-dialog[open]');if(dialog)(dialog.querySelector('[data-wf-action="delete-edge"]') || dialog.querySelector('[data-wf-action="close-overlay"]'))?.focus({preventScroll:true});else focusNode(selected);
        toast('선택한 연결만 초안에서 제거했습니다. 단절된 흐름은 다시 연결해야 저장할 수 있습니다.');
      }
      else if (name==='layout') { tidyLayout(); }
      else if(name==='quote-generation') {await loadGenerationEstimate();}
      else if(name==='prepare-generation-source') {
        const target=firstGenerationNode();
        if(!target)throw new Error('준비할 생성 노드가 없습니다.');
        const execution={mode:'node',targetNodeId:target.id};
        const context=await requestPlan(execution);
        if (context.plan.blocked) throw new Error(context.plan.blocked.message);
        if (context.plan.requiresGeneration && !context.plan.deferredStages?.length) { toast('준비할 소스 노드가 없습니다. 비용 확인으로 진행하세요.'); return; }
        await runFromPlan(execution,context,button);
      }
      else if(name==='run'||name==='run-all') {
        await requestRunAll(false,button);
      }
      else if(name==='run-all-keep') {
        if(!runAllDialog || runAllDialog.epoch!==contextEpoch || runAllDialog.targetId!==workflow?.id)throw new Error('프로젝트 또는 워크플로우가 변경되었습니다. 전체 실행을 다시 여세요.');
        if(runAllDialog.plan.nothingToRun)throw new Error('실행할 노드가 없습니다. 완료된 결과를 유지합니다.');
        const context=runAllDialog;runAllDialog=null;$('#wf-run-all-dialog')?.close();
        await runFromPlan({mode:'all',refresh:false},context,context.opener);
      }
      else if(name==='run-all-refresh') {
        if(!runAllDialog || runAllDialog.epoch!==contextEpoch || runAllDialog.targetId!==workflow?.id)throw new Error('프로젝트 또는 워크플로우가 변경되었습니다. 전체 실행을 다시 여세요.');
        const opener=runAllDialog.opener;runAllDialog=null;$('#wf-run-all-dialog')?.close();
        await requestRunAll(true,opener);
      }
      else if(name==='run-node') {
        const targetNodeId=button.dataset.id || selected;
        if(!workflow.nodes.some(node=>node.id===targetNodeId))throw new Error('선택한 노드를 찾을 수 없습니다.');
        await executionRequest({mode:'node',targetNodeId},button);
      }
      else if(name==='toggle-skip') {
        const targetNodeId=button.dataset.id || selected;
        if(!workflow.nodes.some(node=>node.id===targetNodeId))throw new Error('선택한 노드를 찾을 수 없습니다.');
        if(!workflow.id || dirty || !owns(workflow))throw new Error('저장한 뒤 건너뛰기를 설정할 수 있습니다.');
        const epoch=contextEpoch,targetId=workflow.id,targetKey=stashKey(),skipped=!isNodeSkipped(targetNodeId);
        const result=await post(`/api/workflows/${targetId}/skips`,{nodeId:targetNodeId,skipped,expectedVersion:workflow.version});
        if(epoch===contextEpoch && workflow?.id===targetId) {workflow.skippedNodes=result.skippedNodes;if(saved)saved.skippedNodes=result.skippedNodes;paint();}
        else {const stashed=graphStashes.get(targetKey);if(stashed){stashed.workflow.skippedNodes=result.skippedNodes;if(stashed.saved)stashed.saved.skippedNodes=result.skippedNodes;}}
      }
      else if(name==='confirm-generation-run') {
        const snapshot=generationConsentSnapshot,plan=generationEstimate;
        if(!snapshot||!plan?.id||snapshot.key!==generationInputKey()||generationEstimateKey!==snapshot.key||Date.parse(plan.expiresAt)<=Date.now())throw new Error('후보·입력·버전·공개 결정이 바뀌었거나 견적이 만료되었습니다. 새 견적을 확인하세요.');
        if(!plan.aggregate?.quoted&&!generationEstimateAcknowledged)throw new Error('모든 미확인 견적에 대한 비용 동의가 필요합니다.');
        if(dirty||hasEpisodeChanges?.(snapshot.episodeId))throw new Error('견적 후 편집이 바뀌었습니다. 저장하고 새 견적을 확인하세요.');
        const epoch=contextEpoch,targetId=snapshot.workflowId,targetEpisodeId=snapshot.episodeId;
        const payload={episodeId:targetEpisodeId,...copy(snapshot.options),allowGeneration:true,generationPlanId:plan.id,generationFingerprint:plan.fingerprint,acceptUnquotedEstimate:generationEstimateAcknowledged};
        $('#wf-confirm-dialog')?.close();generationConsent=false;generationConsentSnapshot=null;pendingPlan=null;pendingExecution=null;invalidateGenerationEstimate();
        const result=await post(`/api/workflows/${targetId}/run`,payload);
        if(epoch!==contextEpoch)return;
        runs.unshift(result);selectedRunId=result.id;inspectorTab='results';paint();schedulePoll();toast('승인한 전체 후보의 생성을 시작했습니다.');
      }
      else if (name==='refresh-history') {await loadVersions();updateSummary();if(inspectorTab==='history')refreshInspector();}
      else if (name==='restore-workflow') {if(dirty || saving)throw new Error('현재 초안을 먼저 저장해 주세요.');restoreVersion=selectedVersion()?.version;generationConsent=false;rememberOverlay(button);paint();$('#wf-confirm-dialog')?.showModal();}
      else if (name==='confirm-restore') {
        if(dirty || saving || !restoreVersion)throw new Error('현재 초안을 저장하고 복원 버전을 다시 선택해 주세요.');
        const epoch=contextEpoch,startRevision=revision,target=workflow.id,result=await post(`/api/workflows/${target}/restore`,{version:restoreVersion,expectedVersion:workflow.version});
        if(epoch!==contextEpoch || revision!==startRevision || workflow?.id!==target)throw new Error('복원은 저장됐으며 로컬 편집은 보존했습니다. 최신 기록과 비교해 주세요.');
        workflow=copy(result);saved=copy(result);workflows=workflows.map(item=>item.id===result.id?copy(result):item);dirty=false;restoreVersion=null;selected=workflow.nodes.some(node=>node.id===selected)?selected:workflow.nodes[0]?.id;revision++;resetDrafts();await loadVersions();paint();toast(`새 버전 v${result.version}으로 복원했습니다. 이전 기록은 보존됩니다.`);
      }
      else if (name==='restore-node') {if(dirty || saving)throw new Error('현재 초안을 먼저 저장해 주세요.');const previous=selectedVersion()?.snapshot?.nodes.find(node=>node.id===selected);if(!previous)throw new Error('선택 버전에 이 노드가 없습니다.');const node=selectedNode();node.config=copy(previous.config);for(const key of ['label','notes']){if(previous[key]!==undefined)node[key]=previous[key];else delete node[key];}changed();inspectorTab='settings';paint();toast('선택한 노드의 설정을 초안에 불러왔습니다. 저장하면 새 버전이 됩니다.');}
      else if (name==='refresh-generation') {await loadGeneration();}
      else if (name==='refresh-generation-job') {await loadGenerationJob(button.dataset.id);}
      else if (name==='recover-generation-job') {await post(`/api/generations/${encodeURIComponent(button.dataset.id)}/recover`);await loadGenerationJob(button.dataset.id);toast('기존 생성 요청의 상태를 다시 확인합니다. 새 생성 요청은 보내지 않았습니다.');}
      else if (name==='apply-generation-job') {
        const epoch=contextEpoch,job=copy(generationJobs.get(button.dataset.id));
        if(!job || job.status!=='completed' || job.applied)throw new Error('적용 가능한 완료 결과를 먼저 확인해 주세요.');
        if(hasEpisodeChanges?.(job.episodeId))throw new Error('에피소드 편집을 먼저 저장해 주세요. 현재 초안은 보존됩니다.');
        await onRunUpdated?.();
        if(epoch!==contextEpoch)throw new Error('프로젝트가 변경되었습니다. 선택한 프로젝트에서 다시 적용하세요.');
        const current=getEpisodes().find(item=>item.id===job.episodeId);
        if(!current || hasEpisodeChanges?.(job.episodeId))throw new Error('에피소드가 변경되었습니다. 현재 편집을 저장하고 다시 확인해 주세요.');
        await post(`/api/generations/${encodeURIComponent(job.id)}/apply`,{expectedVersion:current.version,sceneId:job.sceneId});if(epoch!==contextEpoch)return;await onRunUpdated?.();if(epoch!==contextEpoch)return;await loadGenerationJob(job.id);toast('기존 생성 결과를 장면의 새 버전으로 적용했습니다. 새 생성 비용은 발생하지 않습니다.');
      }
      else if (name==='refresh-runs') { await loadRuns(); updateExecution(); }
      else if (name==='cancel-run') { await post(`/api/workflows/${workflow.id}/runs/${button.dataset.id}/cancel`); await loadRuns(); updateExecution(); toast('실행 취소를 요청했습니다.'); }
      else if (name==='review-approve' || name==='review-changes') { await recordReview(name==='review-approve'?'approved':'changes_requested'); }
    } finally { pending=false; button.disabled=false; updateSummary();updateExecution(); }
  }

  function liveEpisode(targetId) {
    return getEpisode?.(targetId) || getEpisodes().find(item => item.id === targetId);
  }

  async function openGeneration({episode:targetEpisodeSnapshot,episodeId:targetEpisodeId,sceneIndex:targetSceneIndex,sceneId:targetSceneId,slotId:targetSlotId,prompt:targetPrompt}={}) {
    const targetId=targetEpisodeId || targetEpisodeSnapshot?.id || episodeId;
    const targetEpisode=targetEpisodeSnapshot?.id===targetId?targetEpisodeSnapshot:liveEpisode(targetId);
    if(!targetEpisode)throw new Error('먼저 에피소드를 선택하세요.');
    bindProject({episodeId:targetEpisode.id,channelId:targetEpisode.channelId});
    await load();
    if(episodeId!==targetId)throw new Error('프로젝트 또는 워크플로우가 변경되었습니다.');
    if(!owns(workflow))throw new Error('프로젝트용 워크플로우 복사본을 먼저 만드세요.');
    if(mutationReason())throw new Error(mutationReason());
    const scenes=targetEpisode.scenes || [],scene=targetSceneId?scenes.find(item=>item.id===targetSceneId):scenes[Number(targetSceneIndex ?? 0)];
    if(!scene)throw new Error('선택한 노드 또는 대상을 찾을 수 없습니다.');
    if(targetSlotId&&!scene.slots?.some(slot=>slot.id===targetSlotId))throw new Error('선택한 노드 또는 대상을 찾을 수 없습니다.');
    const index=scenes.indexOf(scene),matches=workflow.nodes.filter(node=>node.type==='generate'&&(node.config?.sceneId?node.config.sceneId===scene.id:Number(node.config?.sceneIndex ?? 0)===index)&&(node.config?.slotId || null)===(targetSlotId || null));
    let node=selectedNode()?.type==='generate'&&matches.some(item=>item.id===selected)?selectedNode():matches.length===1?matches[0]:null;
    if(matches.length>1&&!node)throw new Error('이 장면에 생성 노드가 여러 개입니다. 캔버스에서 정확한 노드를 선택하세요.');
    if(!node) {
      const storyboards=workflow.nodes.filter(item=>item.type==='storyboard');
      const anchor=selectedNode()?.type==='storyboard'?selectedNode():storyboards.length===1?storyboards[0]:null;
      if(!anchor)throw new Error('생성 입력의 스토리보드 노드를 정확히 선택하세요.');
      const slot=findWorkflowNodeSlot(workflow.nodes,{x:anchor.x+270,y:anchor.y});if(!slot)throw new Error('캔버스에 새 노드를 놓을 빈 공간이 없습니다. 기존 노드를 정리한 뒤 다시 시도하세요.');const id=newId();workflow=addWorkflowNode(workflow,'generate',{id,afterNodeId:anchor.id,x:slot.x,y:slot.y,config:{...generationConfig(index),sceneId:scene.id,...(targetSlotId?{slotId:targetSlotId,targetMode:'slot'}:{})}});
      node=workflow.nodes.find(item=>item.id===id);
    }
    node.config.sceneId=scene.id;node.config.sceneIndex=index;
    if(targetPrompt!==undefined)node.config.prompt=targetPrompt;
    selected=node.id;inspectorTab='settings';generationTargetEpisode=targetEpisode;generationTargetSceneId=scene.id;
    changed('generation:target');paint();return copy(workflow);
  }

  function mount() {
    host=document.querySelector('#workflow-host');
    if (!host || host.dataset.wfMounted==='true') return;
    host.dataset.wfMounted='true';
    mountController=new AbortController();
    const listen=(type,listener,options={})=>host.addEventListener(type,listener,{...(typeof options==='boolean'?{capture:options}:options),signal:mountController.signal});
    paint();
    contextMenu=createContextMenu({onAction:(id,context)=>contextAction(id,context).catch(error=>toast(error.status===409&&!error.code?'워크플로우가 다른 작업에서 변경됐습니다. 현재 초안을 보존했습니다.':error.message,true))});
    infoTooltips=document.body.dataset.workbench==='project'?null:installInfoTooltips(host);
    
    listen('contextmenu',event=>{
      const canvas=event.target.closest('#workflow-canvas');if(!canvas || event.target.closest('input,textarea,select,[contenteditable="true"]'))return;
      const node=event.target.closest('.wf-node');event.preventDefault();
      openContextMenu({nodeId:node?.dataset.nodeId || null,anchor:node?nodeControl(node.dataset.nodeId):canvas,x:event.clientX,y:event.clientY});
    });
    const syncCanvasCardFromNode = node => {
      if (!node) return;
      const card = host?.querySelector(`.wf-node[data-node-id="${CSS.escape(node.id)}"]`);
      if (!card) return;
      const label = card.querySelector('.wf-node-label');
      if (label) label.textContent = nodeName(node);
      const content = card.querySelector('.wf-node-content p');
      if (content) content.textContent = nodeSummary(node);
      const actorEl = card.querySelector('.wf-node-actor');
      if (actorEl) actorEl.textContent = describeFlowActor(node).actor;
    };
    const applyNodeFieldEdit = (node, key, target) => {
      if (!node || !key) return;
      if (target.value) node[key] = target.value;
      else delete node[key];
      changed(`${node.id}:${key}`);
      syncCanvasCardFromNode(node);
    };
    const applyNodeConfigEdit = (node, key, target, fromFlow = false) => {
      if (!node || !key) return;
      node.config ||= {};
      if (target.type === 'number' && target.value !== '' && !target.checkValidity()) return;
      if (target.type === 'checkbox') node.config[key] = target.checked;
      else if ((key === 'limit' || key === 'slotId') && target.value === '') delete node.config[key];
      else if (key === 'sceneIndex') {
        if (target.value === '') return;
        node.config.sceneIndex = Number(target.value) - 1;
        const targetEpisode = liveEpisode(episodeId) || generationTargetEpisode, scene = targetEpisode?.scenes?.[node.config.sceneIndex];
        node.config.sceneId = scene?.id || '';
        generationTargetSceneId = node.config.sceneId || null;
        if (node.config.slotId && !scene?.slots?.some(slot => slot.id === node.config.slotId && ['video-bg', 'image-gen'].includes(slot.role))) delete node.config.slotId;
      } else node.config[key] = target.type === 'number' ? Number(target.value) : target.value;
      if (key === 'model') node.config.params = {};
      if (node.type === 'generate' && ['model', 'sceneIndex', 'slotId', 'prompt'].includes(key)) invalidateGenerationEstimate();
      changed(`${node.id}:config:${key}`);
      syncCanvasCardFromNode(node);
      if (fromFlow) {
        const step = host?.querySelector(`.wf-flow-step[data-flow-node-id="${CSS.escape(node.id)}"]`);
        const actorBadge = step?.querySelector('.wf-flow-actor-badge');
        const toolBadge = step?.querySelector('.wf-flow-tool-badge');
        if (actorBadge || toolBadge) {
          const actor = describeFlowActor(node);
          if (actorBadge) actorBadge.textContent = actor.actor;
          if (toolBadge) toolBadge.textContent = actor.tool;
        }
      }
      if (node.type === 'generate' && (key === 'model' || key === 'sceneIndex')) {
        if (!fromFlow) refreshInspector();
        if (key === 'model') loadGeneration();
      }
    };
    const updateDraftEdgePreview = (clientX, clientY) => {
      const svg = $('#wf-edges'), canvas = $('#workflow-canvas');
      if (!svg || !canvas || drag?.type !== 'connect' || !workflow) return;
      const source = workflow.nodes.find(item => item.id === drag.sourceId);
      if (!source) return;
      host.querySelectorAll('.wf-node.is-connect-target').forEach(el => el.classList.remove('is-connect-target'));
      const hit = document.elementFromPoint(clientX, clientY);
      const targetEl = hit?.closest?.('.wf-port.input, .wf-node');
      const targetId = targetEl?.dataset?.id || targetEl?.dataset?.nodeId || '';
      const targetNode = targetId && targetId !== source.id ? workflow.nodes.find(item => item.id === targetId) : null;
      let x2, y2;
      if (targetNode) {
        host.querySelector(`.wf-node[data-node-id="${CSS.escape(targetNode.id)}"]`)?.classList.add('is-connect-target');
        x2 = targetNode.x;
        y2 = targetNode.y + HEIGHT - 21;
      } else {
        const pt = canvasPoint(clientX, clientY);
        if (!pt) return;
        x2 = pt.x;
        y2 = pt.y;
      }
      const x1 = source.x + WIDTH, y1 = source.y + HEIGHT - 21;
      const bend = Math.max(65, Math.abs(x2 - x1) * 0.45);
      const d = `M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`;
      let draft = svg.querySelector('#wf-edge-draft');
      if (!draft) {
        draft = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        draft.id = 'wf-edge-draft';
        svg.appendChild(draft);
      }
      draft.setAttribute('d', d);
    };
    listen('click',event=>{
      if(suppressPortClick && event.target.closest('.wf-port.output')){suppressPortClick=false;event.preventDefault();return;}
      const link=event.target.closest('[data-wf-section]');
      if(link){
        event.preventDefault();
        const href=link.getAttribute('href');
        syncActiveSectionNav(href);
        const section=(href==='#workflow-canvas' && viewMode==='flow')?($('#wf-agent-flow') || $(href)):$(href);
        if(section){if(section.tagName==='DETAILS')section.open=true;section.scrollIntoView({block:'start'});(section.tagName==='DETAILS'?section.querySelector('summary'):section)?.focus({preventScroll:true});}
        return;
      }
      const edgePath=event.target.closest('#wf-edges path[data-edge-id]');
      if(edgePath) {
        const edge=workflow?.edges.find(item=>item.id===edgePath.dataset.edgeId);
        if(edge) {
          selectNode(edge.source);
          connectionNodeId=edge.source;connecting=edge.source;
          const dialog=$('#wf-connect-dialog');
          if(dialog) {
            dialog.innerHTML=connectDialogHtml();
            const sourceSelect=$('#wf-connect-source'),targetSelect=$('#wf-connect-target');
            if(sourceSelect)sourceSelect.value=edge.source;
            if(targetSelect)targetSelect.value=edge.target;
            dialog.querySelector(`.wf-connection-list [data-edge-id="${CSS.escape(edge.id)}"]`)?.classList.add('is-highlighted');
            rememberOverlay($('#workflow-canvas'),edge.source);
            syncMutationControls();
            if(!dialog.open)dialog.showModal();
          }
        }
        return;
      }
      const button=event.target.closest('[data-wf-action]');
      if(button) action(button).catch(error=>toast(error.status===409&&!error.code?'워크플로우가 다른 작업에서 변경됐습니다. 현재 편집을 보존했습니다. 새 이름으로 복사하거나 변경을 되돌린 뒤 새로고침하세요.':error.message,true));
    });
    listen('close',event=>{const dialog=event.target;if(!dialog.matches?.('dialog') || dialog.open)return;if(dialog.id==='wf-confirm-dialog'){confirmDialogEpoch++;generationEstimateRequest++;generationEstimateLoading=false;restoreVersion=null;generationConsent=false;generationConsentSnapshot=null;pendingPlan=null;pendingExecution=null;generationTargetEpisode=null;generationEstimate=null;generationEstimateKey='';generationEstimateError='';generationEstimateAcknowledged=false;restoreOverlayFocus(dialog);return;}if(!dialog.matches('dialog.wf-overlay'))return;if(dialog.id==='wf-delete-node-dialog')deleteNodeId=null;if(dialog.id==='wf-run-all-dialog')runAllDialog=null;if(dialog.id==='wf-blueprint-dialog')resetBlueprintResult();if(dialog.id==='wf-stage-dialog'){publishReadinessRequest++;publishReadinessResult=null;}restoreOverlayFocus(dialog);},true);
    listen('toggle',event=>{
      const target=event.target;
      if(target?.id==='wf-run-history' && target.open && !runHistoryLoaded && !runHistoryLoading)loadRunHistory();
      else if(target?.matches?.('.wf-history-record') && target.open)loadRunHistoryDetail(target);
      else if(target?.matches?.('[data-testid="wf-agent-trace"]')) {
        traceExpanded=target.open;
        if(target.open && activeRun()?.id && (activeRun().id!==traceRunId || (!traceEvents.length && !traceLoading))) loadRunTrace(activeRun().id);
      }
    },true);
    listen('input',event=>{
      const target=event.target;
      if(target.id==='wf-add-search'){const wasEmpty=!palette.query;palette.query=target.value;if(!target.value && !wasEmpty && palette.defaultType && paletteMatches('').includes(palette.defaultType))palette.type=palette.defaultType;refreshPalette();return;}
      if(target.id==='wf-add-label'){palette.label=target.value;return;}
      if(target.id==='wf-blueprint-topic'){blueprintForm.topic=target.value;if(blueprint.topicError){blueprint.topicError='';renderBlueprint();}return;}
      if(target.id==='wf-disclosure-rationale'){disclosure.rationale=target.value;invalidateGenerationEstimate();return;}
      if(target.id==='wf-disclosure')return;
      if(mutationReason())return;
      if (target.dataset.reviewNotes) { reviewNotes.set(target.dataset.reviewNotes,target.value); return; }
      if (target.id==='wf-name') {workflow.name=target.value;changed('name');}
      else if (target.hasAttribute('data-workflow-name') && workflow) {workflow.name=target.value;changed('name');}
      else if (target.dataset.wfFlowField || target.dataset.wfFlowConfig || target.dataset.wfFlowParam) {
        const nodeId=target.dataset.nodeId,node=workflow?.nodes.find(item=>item.id===nodeId);
        if(!node)return;
        if(selected!==nodeId){
          selected=nodeId;
          host.querySelectorAll('.wf-node').forEach(el=>el.classList.toggle('selected',el.dataset.nodeId===nodeId));
          host.querySelectorAll('.wf-flow-step').forEach(el=>el.classList.toggle('selected',el.dataset.flowNodeId===nodeId));
        }
        if(target.dataset.wfFlowField) applyNodeFieldEdit(node,target.dataset.wfFlowField,target);
        else if(target.dataset.wfFlowConfig) applyNodeConfigEdit(node,target.dataset.wfFlowConfig,target,true);
        else if(target.dataset.wfFlowParam) {
          if(!target.checkValidity())return;
          const params=(node.config ||= {}).params ||= {},key=target.dataset.wfFlowParam,type=target.dataset.paramType;
          if(target.value==='' && target.type!=='checkbox')delete params[key];
          else params[key]=type==='boolean'?target.checked:['integer','number'].includes(type)?Number(target.value):target.value;
          changed(`${node.id}:param:${key}`);
          if(node.type==='generate')invalidateGenerationEstimate();
        }
        if(!$('#wf-overlay-inspector')?.contains(document.activeElement)) refreshInspector();
      }
      else if (target.dataset.wfField && selectedNode()) {applyNodeFieldEdit(selectedNode(),target.dataset.wfField,target);}
      else if (target.dataset.wfConfig && selectedNode()) {applyNodeConfigEdit(selectedNode(),target.dataset.wfConfig,target,false);}
      else if (target.dataset.wfParam && selectedNode()) {
        if (!target.checkValidity()) return;
        const params=selectedNode().config.params ||= {},key=target.dataset.wfParam,type=target.dataset.paramType;
        if(target.value==='' && target.type!=='checkbox') delete params[key];
        else params[key]=type==='boolean'?target.checked:['integer','number'].includes(type)?Number(target.value):target.value;
        changed(`${selected}:param:${key}`);
        if (selectedNode().type==='generate') invalidateGenerationEstimate();
      }
    });
    listen('focusout',()=>drafts.closeGroup());
    listen('change',async event=>{
      const target=event.target;
      if(target.id==='wf-add-type'){if(TYPES[target.value]){palette.type=target.value;if(!paletteMatches().includes(target.value)){palette.query='';const search=$('#wf-add-search');if(search)search.value='';}refreshPalette();}return;}
      if(target.id==='wf-blueprint-style'){blueprintForm.style=Object.hasOwn(BLUEPRINT_STYLES,target.value)?target.value:'explainer';return;}
      if(target.id==='wf-blueprint-generation'){blueprintForm.includeGeneration=target.checked;return;}
      if(target.id==='wf-blueprint-publish'){blueprintForm.includePublish=target.checked;return;}
      if (target.dataset.wfCoordinate) {
        const node=selectedNode(),coord=target.dataset.wfCoordinate;
        if (!node || mutationReason() || !target.checkValidity() || target.value==='') return;
        const value=Number(target.value),toX=coord==='x'?value:node.x,toY=coord==='y'?value:node.y;
        if (introducesNewOverlap(node.x,node.y,toX,toY,workflow.nodes.filter(item=>item.id!==node.id))) {target.value=node[coord];return;}
        if (node[coord]!==value) {node[coord]=value;updateNodePosition(node);changed(`${selected}:coordinate:${coord}`);}
        return;
      }
      if(event.target.id==='wf-disclosure') {
        disclosure.containsSyntheticMedia=event.target.value===''?null:event.target.value==='true';invalidateGenerationEstimate();return;
      }
      if(event.target.id==='wf-episode'&&!project) {episodeId=event.target.value || null;generationTargetEpisode=null;generationTargetSceneId=null;generationConsent=false;generationConsentSnapshot=null;invalidateGenerationEstimate();}
      if(event.target.id==='wf-select') {
        const choice=event.target.value;if(!choice)return;
        try {
          const next=workflows.find(item=>item.id===choice);
          if(!next||(project&&next.episodeId&&!owns(next)))throw new Error('다른 프로젝트의 그래프는 선택할 수 없습니다.');
          stashGraph();selectGraph(next);projectSelections.set(projectKey(),next.id);
          await Promise.all([loadRuns(),loadVersions()]);paint();
        }catch(error){toast(error.message,true);}
      }
      if (['wf-inspector-run','wf-results-run'].includes(event.target.id)) {selectedRunId=event.target.value;refreshInspector();const jobId=activeRun()?.nodeRuns?.find(node=>node.nodeId===selected)?.output?.generationJobId;if(jobId)loadGenerationJob(jobId);}
      if (event.target.id==='wf-node-history-version') {compareVersion=Number(event.target.value);refreshInspector();if($('#wf-history'))$('#wf-history').innerHTML=historyHtml();}
      
      updateExecution();
    });
    listen('submit',event=>{
      if (event.target.matches('[data-run-history-search]')) {
        event.preventDefault();
        const query=String(new FormData(event.target).get('q') || '').trim();
        loadRunHistory({page:1,query});
        return;
      }
      if (!['wf-connect-form','wf-connect-dialog-form'].includes(event.target.id)) return;
      event.preventDefault();
      const form=new FormData(event.target);
      try { connect(String(form.get('source') || ''),String(form.get('target') || ''));$('#wf-connect-dialog')?.close(); }
      catch(error) { toast(error.message,true); }
    });
    listen('wheel',event=>{const canvas=event.target.closest('#workflow-canvas');if(!canvas||canvas.dataset.layout==='stacked')return;event.preventDefault();const rect=canvas.getBoundingClientRect();zoom(Math.exp(-event.deltaY*0.0015),{x:event.clientX-rect.left,y:event.clientY-rect.top});},{passive:false});
    listen('pointerdown',event=>{
      const canvas=event.target.closest('#workflow-canvas');
      if (!canvas || event.button!==0) return;
      const outputPort=event.target.closest('.wf-port.output');
      if(outputPort) {
        if(canvas.dataset.layout==='stacked' || mutationReason() || saving || pending) return;
        drag={type:'connect',sourceId:outputPort.dataset.id,startX:event.clientX,startY:event.clientY,x:event.clientX,y:event.clientY,moved:false,pointerId:event.pointerId};
        return;
      }
      if (event.target.closest('.wf-port,.wf-node-menu,.wf-zoom,select,input,#wf-edges path[data-edge-id]')) return;
      const header=event.target.closest('.wf-node-header');
      if(header&&(mutationReason() || saving || pending)){selectNode(header.dataset.id);return;}
      if (header && canvas.dataset.layout==='stacked') return;
      if (header) {selectNode(header.dataset.id);const node=selectedNode();drag={type:'node',id:node.id,x:event.clientX,y:event.clientY,nodeX:node.x,nodeY:node.y,moved:false};}
      else if (!event.target.closest('.wf-node')) drag={type:'pan',x:event.clientX,y:event.clientY,panX:pan.x,panY:pan.y,autoFit};
      else return;
      host.setPointerCapture(event.pointerId);
      canvas.classList.add('dragging');
    });
    listen('pointermove',event=>{
      if (!drag) return;
      if (drag.type==='connect') {
        const dist=Math.hypot(event.clientX-drag.startX,event.clientY-drag.startY);
        if(!drag.moved && dist>=6) {
          drag.moved=true;
          try { host.setPointerCapture(drag.pointerId); } catch {}
          $('#workflow-canvas')?.classList.add('connecting');
        }
        if(drag.moved) {
          drag.x=event.clientX;drag.y=event.clientY;
          updateDraftEdgePreview(event.clientX,event.clientY);
        }
        return;
      }
      if (drag.type==='pan') {autoFit=false;pan={x:drag.panX+event.clientX-drag.x,y:drag.panY+event.clientY-drag.y};transform();}
      else {if(mutationReason() || saving || pending)return;const node=workflow.nodes.find(item=>item.id===drag.id);if(!node)return;node.x=Math.max(0,Math.min(10000,drag.nodeX+(event.clientX-drag.x)/scale));node.y=Math.max(0,Math.min(10000,drag.nodeY+(event.clientY-drag.y)/scale));drag.moved=true;updateNodePosition(node);}
    });
    const finishDrag=event=>{
      if(drag?.type==='connect') {
        const moved=drag.moved,sourceId=drag.sourceId;
        drag=null;
        $('#wf-edge-draft')?.remove();
        host?.querySelectorAll('.wf-node.is-connect-target').forEach(el=>el.classList.remove('is-connect-target'));
        $('#workflow-canvas')?.classList.remove('connecting');
        if(moved && event.type!=='pointercancel') {
          suppressPortClick=true;
          setTimeout(()=>{suppressPortClick=false;},0);
          const hit=document.elementFromPoint(event.clientX,event.clientY);
          const targetEl=hit?.closest?.('.wf-port.input, .wf-node');
          const targetId=targetEl?.dataset?.id || targetEl?.dataset?.nodeId || '';
          if(targetId && targetId!==sourceId) {
            try { connect(sourceId,targetId);toast('노드를 연결했습니다. 저장하면 반영됩니다.'); }
            catch(error) { toast(error.message,true); }
          }
        }
        return;
      }
      if(drag?.type==='node'&&drag.moved){const node=workflow.nodes.find(item=>item.id===drag.id);if(node){if(event.type==='pointercancel' || mutationReason() || saving || pending){node.x=drag.nodeX;node.y=drag.nodeY;updateNodePosition(node);}else{const toX=Math.round(node.x/10)*10,toY=Math.round(node.y/10)*10;if(introducesNewOverlap(drag.nodeX,drag.nodeY,toX,toY,workflow.nodes.filter(item=>item.id!==node.id))){node.x=drag.nodeX;node.y=drag.nodeY;updateNodePosition(node);}else{node.x=toX;node.y=toY;updateNodePosition(node);changed();}}}}else if(drag?.type==='pan'&&event.type==='pointercancel'){pan={x:drag.panX,y:drag.panY};autoFit=drag.autoFit;transform();}drag=null;$('#workflow-canvas')?.classList.remove('dragging');
    };
    listen('pointerup',finishDrag);
    listen('pointercancel',finishDrag);
    if (typeof window !== 'undefined') {
      window.addEventListener('scroll', scheduleScrollSpy, { passive: true, signal: mountController.signal });
      host.closest('.main')?.addEventListener('scroll', scheduleScrollSpy, { passive: true, signal: mountController.signal });
    }
    listen('keydown',event=>{
      if(event.key==='ContextMenu' || (event.shiftKey&&event.key==='F10')) {
        const node=event.target.closest('.wf-node'),canvas=event.target.closest('#workflow-canvas');
        if(canvas){event.preventDefault();openContextMenu({nodeId:node?.dataset.nodeId || null,anchor:node?nodeControl(node.dataset.nodeId):canvas});return;}
      }
      const minimap=event.target.closest('#wf-minimap');
      if (minimap && ['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key)) { event.preventDefault(); const delta=event.key==='ArrowLeft'?50:event.key==='ArrowRight'?-50:0; const vertical=event.key==='ArrowUp'?50:event.key==='ArrowDown'?-50:0; autoFit=false;pan={x:pan.x+delta,y:pan.y+vertical}; transform(); return; }
      if (minimap && ['Enter',' '].includes(event.key)) { event.preventDefault(); const current=minimap.querySelector('.wf-minimap-node.selected') || minimap.querySelector('.wf-minimap-node'); if (current) selectNode(current.dataset.id); return; }
      if (!mutationReason() && (event.ctrlKey || event.metaKey) && !event.target.closest('input,textarea,select,[contenteditable="true"]') && ['z','y'].includes(event.key.toLowerCase())) {event.preventDefault();undoDraft(event.shiftKey || event.key.toLowerCase()==='y');return;}
      if (event.key==='Escape') {connecting=null;if($('#wf-connect-hint'))$('#wf-connect-hint').textContent='연결 선택 취소됨 · 출력 → 입력으로 다시 연결하세요.';}
      const header=event.target.closest('.wf-node-header');
      if (!mutationReason() && !saving && !pending && header && ['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key)) {event.preventDefault();const node=workflow.nodes.find(item=>item.id===header.dataset.id);const fromX=node.x,fromY=node.y,toX=Math.max(0,Math.min(10000,node.x+(event.key==='ArrowLeft'?-10:event.key==='ArrowRight'?10:0))),toY=Math.max(0,Math.min(10000,node.y+(event.key==='ArrowUp'?-10:event.key==='ArrowDown'?10:0)));if(!introducesNewOverlap(fromX,fromY,toX,toY,workflow.nodes.filter(item=>item.id!==node.id))){node.x=toX;node.y=toY;updateNodePosition(node);changed();}}
    });
    // Quick-add palette: a double-click on EMPTY canvas opens it at that point (hit-tested, because pointer capture
    // can retarget the event); picking an option adds immediately. Opening never writes anything.
    listen('dblclick',event=>{
      if(event.button!==0 || !workflow || host.querySelector('dialog[open]'))return;
      const hit=document.elementFromPoint(event.clientX,event.clientY),canvas=hit?.closest('#workflow-canvas');
      if(!canvas || !host.contains(canvas) || hit.closest('.wf-node,.wf-zoom,#wf-minimap,button,a,input,select,textarea,[contenteditable="true"]'))return;
      event.preventDefault();
      openQuickAdd({trigger:canvas,point:canvasPoint(event.clientX,event.clientY)});
    });
    listen('click',event=>{
      const option=event.target.closest?.('.wf-palette-option');
      if(!option || !host.contains(option) || !TYPES[option.dataset.paletteType])return;
      palette.type=option.dataset.paletteType;
      try{quickAdd();}catch(error){reportAuthoringError(error);refreshPalette();}
    });
    listen('keydown',event=>{
      if(event.defaultPrevented || event.isComposing || event.altKey)return;
      const target=event.target;
      if(!target?.closest)return;
      if(target.id==='wf-add-search') {
        if(!['ArrowDown','ArrowUp','Enter'].includes(event.key))return;
        event.preventDefault();
        if(event.key==='Enter'){try{quickAdd();}catch(error){reportAuthoringError(error);refreshPalette();}return;}
        const matches=paletteMatches();
        if(!matches.length)return;
        palette.type=matches[(matches.indexOf(palette.type)+(event.key==='ArrowDown'?1:-1)+matches.length)%matches.length];
        refreshPalette();return;
      }
      if(target.id==='wf-blueprint-topic') {if(event.key==='Enter'){event.preventDefault();generateBlueprint();}return;}
      // Canvas shortcuts: ignored while typing, while any dialog is open, and outside the canvas.
      if(!workflow || target.closest('input,textarea,select,[contenteditable="true"]') || host.querySelector('dialog[open]') || !target.closest('#workflow-canvas') || target.closest('.wf-zoom,#wf-minimap'))return;
      const modified=event.ctrlKey || event.metaKey;
      const actingNodeId=()=>{const id=target.closest('.wf-node')?.dataset.nodeId;if(id && id!==selected)selectNode(id);return selected;};
      if(event.key==='/' && !modified) {event.preventDefault();openQuickAdd({trigger:target.closest('button') || $('#workflow-canvas')});return;}
      if(modified && !event.shiftKey && event.key.toLowerCase()==='d') {
        event.preventDefault();
        if(!event.repeat)try{duplicateNode(actingNodeId());}catch(error){reportAuthoringError(error);}
        return;
      }
      if((event.key==='Delete' || event.key==='Backspace') && !modified) {
        event.preventDefault();
        if(event.repeat)return;
        const control=nodeControl(actingNodeId(),'select-node');
        if(control)action(control,'confirm-delete-node').catch(reportAuthoringError);
      }
    });
    if(workflow?.id && (!project || owns(workflow))) {
      const mountedHost=host,epoch=pollEpoch,context=contextEpoch,targetId=workflow.id,targetEpisodeId=episodeId;
      const current=()=>host===mountedHost && mountedHost.isConnected && epoch===pollEpoch && context===contextEpoch && workflow?.id===targetId && episodeId===targetEpisodeId;
      loadRuns().then(()=>{if(current()){updateExecution();updateSummary();}}).catch(error=>{if(current())toast(`실행 기록을 불러오지 못했습니다: ${error.message}`,true);});
    }
  }

  function updateNodePosition(node) {
    const element=host?.querySelector(`[data-node-id="${node.id}"]`);
    if (element) {element.style.left=`${node.x}px`;element.style.top=`${node.y}px`;}
    if (selected===node.id) {if($('#wf-node-x'))$('#wf-node-x').value=Math.round(node.x);if($('#wf-node-y'))$('#wf-node-y').value=Math.round(node.y);}
    drawEdges();
  }

  function destroy() {
    stashGraph();generationLoad++;
    pollEpoch++;
    clearTimeout(timer); timer=null;
    clearTimeout(generationTimer); generationTimer=null;
    if (minimapRaf) cancelAnimationFrame(minimapRaf); minimapRaf=0;
    if (resizeRaf) cancelAnimationFrame(resizeRaf); resizeRaf=0;
    if (scrollSpyRaf) cancelAnimationFrame(scrollSpyRaf); scrollSpyRaf=0;
    traceRequest++;
    canvasObserver?.disconnect();canvasObserver=null;observedCanvas=null;
    contextMenu?.destroy();contextMenu=null;infoTooltips?.destroy();infoTooltips=null;
    resetBlueprintResult();clearTimeout(authoringTimer);authoringTimer=null;authoringStatus='';
    mountController?.abort(); mountController=null;
    if (host) { host.dataset.wfMounted=''; host.innerHTML=''; }
    host=null;overlayTrigger=null;overlayNodeId=null;overlayAction=null;overlayScope=null;connectionNodeId=null;deleteNodeId=null;drag=null;
  }
  return {load,mount,destroy,save,openGeneration,bindProject,getContext,getActivity,selectNode,hasChanges:()=>dirty,hasAnyChanges:()=>dirty || [...graphStashes.entries()].some(([key,value])=>key!==stashKey()&&value.dirty),html:()=>'<div id="workflow-host"></div>'};
}
