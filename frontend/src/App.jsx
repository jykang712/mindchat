import { useEffect, useRef, useState } from 'react'
import './App.css'
import { mindchatApi } from './mindchatApi'

const emotionOptions = [
  { value: '기쁨', emoji: '☀️', tone: 'joy', description: '기분이 좋고 즐거워요' },
  { value: '불안', emoji: '🌫️', tone: 'anxiety', description: '걱정되거나 초조해요' },
  { value: '슬픔', emoji: '🌧️', tone: 'sadness', description: '마음이 가라앉고 울적해요' },
  { value: '분노', emoji: '🔥', tone: 'anger', description: '화가 나거나 답답해요' },
  { value: '당황', emoji: '🫧', tone: 'confusion', description: '어떻게 해야 할지 모르겠어요' },
  { value: '잘 모르겠어요', emoji: '💭', tone: 'unknown', description: '아직 감정을 표현하기 어려워요' },
]

const suggestedPrompts = [
  '요즘 잠들기 전 걱정이 많아요.',
  '사람들과 있을 때 괜히 위축돼요.',
  '오늘은 작은 일에도 기분이 좋았어요.',
]

function getEmotion(value) {
  return emotionOptions.find((emotion) => emotion.value === value) ?? emotionOptions[5]
}

const trackedEmotions = emotionOptions.slice(0, 5).map(emotion => emotion.value)
const LEGACY_STORAGE_KEY = 'mindgyeol.daily-rooms.v1'
const EMPTY_SCREENING = { start: '', observed: 0, sadness: 0, anxiety: 0, phq: false, gad: false }
const dateFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
})
function dayKey(value = new Date()) {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value
  const d = new Date(value)
  if (!value || Number.isNaN(d.getTime())) return ''
  const p = Object.fromEntries(dateFormatter.formatToParts(d).map(x => [x.type, x.value]))
  return `${p.year}-${p.month}-${p.day}`
}
function dateLabel(key, weekday = false) {
  return new Intl.DateTimeFormat('ko-KR', { timeZone: 'UTC', year: 'numeric', month: 'long', day: 'numeric', ...(weekday ? { weekday: 'long' } : {}) }).format(new Date(`${key}T00:00:00Z`))
}
function monthRange(month) {
  const [year, monthNumber] = month.split('-').map(Number)
  const lastDay = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate()
  return [`${month}-01`, `${month}-${lastDay}`]
}

function roomMessages(turns, choices, saving, saveErrors) {
  return turns.flatMap(turn => {
    const suggestedEmotion = turn.suggestedEmotion || '잘 모르겠어요'
    const confirmedEmotion = turn.confirmationStatus === 'ABSTAINED'
      ? '잘 모르겠어요'
      : turn.confirmedEmotion
    return [
      { id: `user-${turn.id}`, role: 'user', content: turn.userMessage },
      {
        id: turn.id, role: 'assistant', content: turn.reply, mode: turn.mode,
        suggestedEmotion, confirmedEmotion,
        selectedEmotion: confirmedEmotion || choices[turn.id] || suggestedEmotion,
        saving: Boolean(saving[turn.id]), saveError: saveErrors[turn.id] || '',
      },
    ]
  })
}

export default function App() {
  const [today, setToday] = useState(() => dayKey())
  const [activeView, setActiveView] = useState('chat')
  const [selectedDate, setSelectedDate] = useState(today)
  const [room, setRoom] = useState(null)
  const [days, setDays] = useState({})
  const [recent, setRecent] = useState(EMPTY_SCREENING)
  const [message, setMessage] = useState('')
  const [pendingDate, setPendingDate] = useState('')
  const sending = useRef(false)
  const deleting = useRef(false)
  const savingIds = useRef(new Set())
  const sendAttempt = useRef(null)
  const [choices, setChoices] = useState({})
  const [saving, setSaving] = useState({})
  const [saveErrors, setSaveErrors] = useState({})
  const [chatError, setChatError] = useState(null)
  const [roomError, setRoomError] = useState('')
  const [roomLoading, setRoomLoading] = useState(true)
  const [revision, setRevision] = useState(0)
  const [historyError, setHistoryError] = useState('')
  const [deleteError, setDeleteError] = useState('')
  const [isDeleting, setIsDeleting] = useState(false)
  const [assessment, setAssessment] = useState(null)
  const [assessmentOrigin, setAssessmentOrigin] = useState('chat')
  const [results, setResults] = useState({})
  const [deferred, setDeferred] = useState({})
  const [month, setMonth] = useState(today.slice(0, 7))
  const readOnly = selectedDate !== today
  const turns = room?.date === selectedDate ? room.turns : []
  const messages = roomMessages(turns, choices, saving, saveErrors)
  const pending = pendingDate === selectedDate
  // Only invite in today's chat, after at least one completed turn.
  // Defer for today or suppress a completed test for 14 days within this app session.
  const invitations = [
    { type: 'PHQ-9', emotion: '슬픔', eligible: recent.phq, count: recent.sadness },
    { type: 'GAD-7', emotion: '불안', eligible: recent.gad, count: recent.anxiety },
  ].filter(item => item.eligible && deferred[item.type] !== today &&
    (!results[item.type] || results[item.type].date < recent.start))
  const showInvitation = !readOnly && !pending && messages.some(m => m.role === 'assistant') && invitations.length > 0

  useEffect(() => { document.title = 'Mind Care Space' }, [])
  useEffect(() => {
    const tick = () => setToday(dayKey())
    const timer = window.setInterval(tick, 1000)
    window.addEventListener('focus', tick)
    return () => { window.clearInterval(timer); window.removeEventListener('focus', tick) }
  }, [])
  useEffect(() => {
    const controller = new AbortController()
    async function loadRoom() {
      try {
        const data = await mindchatApi.room(selectedDate, controller.signal)
        if (controller.signal.aborted) return
        setRoom(data)
        setRoomError('')
      } catch (error) {
        if (!controller.signal.aborted) setRoomError(error.message)
      } finally {
        if (!controller.signal.aborted) setRoomLoading(false)
      }
    }
    loadRoom()
    return () => controller.abort()
  }, [selectedDate, revision, today])

  useEffect(() => {
    const controller = new AbortController()
    async function loadDays() {
      try {
        const data = await mindchatApi.days(...monthRange(month), controller.signal)
        if (controller.signal.aborted) return
        setDays(Object.fromEntries(data.map(day => [day.date, day])))
        setHistoryError('')
      } catch (error) {
        if (!controller.signal.aborted) {
          setDays({})
          setHistoryError(error.message)
        }
      }
    }
    loadDays()
    return () => controller.abort()
  }, [month, revision])

  useEffect(() => {
    const controller = new AbortController()
    async function loadScreening() {
      try {
        const data = await mindchatApi.screening(controller.signal)
        if (!controller.signal.aborted) setRecent(data)
      } catch {
        if (!controller.signal.aborted) setRecent(EMPTY_SCREENING)
      }
    }
    loadScreening()
    return () => controller.abort()
  }, [today, revision])

  function openChat(date = dayKey()) {
    setToday(dayKey())
    if (date !== selectedDate || roomError) {
      setRoomLoading(true)
      setRoomError('')
      if (date === selectedDate) setRevision(value => value + 1)
    }
    setSelectedDate(date)
    setActiveView('chat')
  }
  function goRecords() {
    setActiveView('records')
    // Keep the displayed month when returning from an archived room.
  }
  async function sendMessage(event) {
    event.preventDefault()
    const date = dayKey()
    const text = message.trim()
    if (!text || sending.current || deleting.current || roomLoading || selectedDate !== date) return
    sending.current = true
    setPendingDate(date)
    setChatError(null)
    try {
      const attempt = sendAttempt.current
      if (!attempt || attempt.date !== date || attempt.text !== text) {
        sendAttempt.current = { date, text, id: crypto.randomUUID() }
      }
      await mindchatApi.session()
      const saved = await mindchatApi.send(text, date, sendAttempt.current.id)
      setRoom(current => {
        if (current?.date !== date || current.turns.some(turn => turn.id === saved.turnId)) return current
        return { ...current, roomId: saved.roomId, turns: [...current.turns, saved.turn] }
      })
      sendAttempt.current = null
      setMessage('')
      setRevision(value => value + 1)
    } catch (error) {
      setChatError({ date, text: error.message })
    } finally {
      sending.current = false
      setPendingDate('')
    }
  }

  function updateSelectedEmotion(id, emotion) {
    if (selectedDate !== dayKey() || savingIds.current.has(id)) return
    setChoices(current => ({ ...current, [id]: emotion }))
    setSaveErrors(current => ({ ...current, [id]: '' }))
  }

  async function saveEmotion(id) {
    if (selectedDate !== dayKey() || deleting.current || savingIds.current.has(id)) return
    const target = messages.find(item => item.id === id)
    if (!target?.selectedEmotion || target.confirmedEmotion) return
    const abstained = target.selectedEmotion === '잘 모르겠어요'
    const date = selectedDate
    savingIds.current.add(id)
    setSaving(current => ({ ...current, [id]: true }))
    setSaveErrors(current => ({ ...current, [id]: '' }))
    try {
      const saved = await mindchatApi.confirm(
        id, abstained ? 'ABSTAINED' : 'CONFIRMED', abstained ? null : target.selectedEmotion,
      )
      setRoom(current => current?.date === date
        ? { ...current, turns: current.turns.map(turn => turn.id === id ? saved : turn) }
        : current)
      setRevision(value => value + 1)
    } catch (error) {
      setSaveErrors(current => ({ ...current, [id]: error.message }))
    } finally {
      savingIds.current.delete(id)
      setSaving(current => ({ ...current, [id]: false }))
    }
  }

  async function deleteRecords() {
    if (sending.current || savingIds.current.size || deleting.current) return
    if (!window.confirm('이 브라우저에 연결된 서버의 모든 대화와 감정 기록을 삭제할까요?')) return
    deleting.current = true
    setIsDeleting(true)
    setDeleteError('')
    try {
      await mindchatApi.deleteRooms()
      try { localStorage.removeItem(LEGACY_STORAGE_KEY) } catch { /* Server records are already deleted. */ }
      setRoom(null)
      setDays({})
      setRecent(EMPTY_SCREENING)
      setChoices({})
      setSaveErrors({})
      setResults({})
      setDeferred({})
      setAssessment(null)
      setMessage('')
      setChatError(null)
      sendAttempt.current = null
      openChat()
      setRevision(value => value + 1)
    } catch (error) {
      setDeleteError(error.message)
    } finally {
      deleting.current = false
      setIsDeleting(false)
    }
  }
  function choosePrompt(prompt) { if (selectedDate === dayKey()) { setMessage(prompt); document.getElementById('message')?.focus() } }
  function openAssessment(type) {
    setAssessmentOrigin(activeView === 'records' ? 'records' : 'chat')
    setAssessment(type)
    setActiveView('assessment')
  }
  function closeAssessment() {
    if (assessmentOrigin === 'records') goRecords()
    else openChat()
  }
  const recordsActive = activeView === 'records' || (activeView === 'chat' && readOnly) || (activeView === 'assessment' && assessmentOrigin === 'records')
  const nav = (mobile = false) => <nav className={mobile ? 'mobile-nav' : 'sidebar-nav'} aria-label={mobile ? '모바일 메뉴' : '주요 메뉴'}>
    <button className={`nav-link ${!recordsActive ? 'active' : ''}`} type="button" onClick={() => openChat()}><span className="nav-icon">✳</span><span>오늘의 대화</span>{!recordsActive && <span className="nav-arrow">›</span>}</button>
    <button className={`nav-link ${recordsActive ? 'active' : ''}`} type="button" onClick={goRecords}><span className="nav-icon">◷</span><span>마음 기록</span>{recordsActive && <span className="nav-arrow">›</span>}</button>
  </nav>

  return <div className="app-shell" id="top">
    <aside className="sidebar">
      <button className="brand" type="button" onClick={() => openChat()} aria-label="Mind Care Space 오늘의 대화"><span className="brand-mark">m</span><span className="brand-copy"><strong>Mind Care Space</strong></span></button>
      <div className="sidebar-label">WORKSPACE</div>{nav()}
      <div className="sidebar-spacer" />
      <div className="sidebar-note"><span className="note-sparkle">✦</span><strong>하루, 한 마음 공간</strong><p>오늘의 대화는 오늘 안에서 이어지고, 지난 이야기는 마음 기록에 남아요.</p></div>
      <div className="sidebar-footer"><span className="footer-avatar">마</span><span><strong>나의 마음 공간</strong><small>천천히, 나답게</small></span></div>
      <button className="local-delete" type="button" onClick={deleteRecords} disabled={Boolean(pendingDate) || isDeleting || Object.values(saving).some(Boolean)}>대화와 감정 기록 삭제</button>
    </aside>
    <main className={`workspace ${activeView === 'chat' ? 'chat-workspace' : activeView === 'records' ? 'records-workspace' : 'assessment-workspace'}`}>
      <header className="topbar"><div className="topbar-context"><span className="context-dot"/><span>마음 돌봄 공간</span><span className="context-divider">/</span><span className="context-current">{activeView === 'chat' ? (readOnly ? '지난 대화' : '오늘의 대화') : activeView === 'assessment' ? '마음 건강 검사' : '나의 마음 기록'}</span></div><div className="topbar-actions"><span className="topbar-date"><span className="date-icon">☼</span>{dateLabel(today, true)}</span></div></header>
      {nav(true)}
      {deleteError && <p className="inline-error" role="alert">{deleteError}</p>}
      {activeView === 'chat' ? <>

        <ChatView key={selectedDate} message={message} setMessage={setMessage} messages={messages} pending={pending} blocked={Boolean(pendingDate) || roomLoading || isDeleting} chatError={chatError?.date === selectedDate ? chatError.text : ''} onSubmit={sendMessage} onChoosePrompt={choosePrompt} onSelectEmotion={updateSelectedEmotion} onSaveEmotion={saveEmotion} onGoHome={goRecords} readOnly={readOnly} date={selectedDate} roomLoading={roomLoading} roomError={roomError} onReload={() => openChat(selectedDate)} onToday={() => openChat()} invitation={showInvitation ? <ScreeningInvitation items={invitations} onStart={openAssessment} onLater={() => setDeferred(old => ({...old, ...Object.fromEntries(invitations.map(item => [item.type, today]))}))} /> : null} />
      </> : activeView === 'records' ? <RecordsView days={days} today={today} month={month} setMonth={setMonth} historyError={historyError} onOpenChat={openChat} onOpenAssessment={openAssessment} /> : <AssessmentView key={assessment} type={assessment} onBack={closeAssessment} backLabel={assessmentOrigin === 'records' ? '마음 기록' : '오늘의 대화'} onResult={result => setResults(current => ({ ...current, [assessment]: {...result, date: dayKey()} }))} />}
      {activeView !== 'chat' && <button className="local-delete mobile-delete" onClick={deleteRecords} disabled={Boolean(pendingDate) || isDeleting || Object.values(saving).some(Boolean)}>대화와 감정 기록 삭제</button>}
    </main>
  </div>
}

function ScreeningInvitation({items, onStart, onLater}) {
  return <section className="chat-screening-notice" aria-label="마음 건강 검사 권유" role="region">
    <div className="invitation-copy"><span className="section-kicker">MIND HEALTH CHECK</span><strong>최근 마음 상태를 함께 살펴볼까요?</strong><p>최근 14일 중 {items.map(item => `${item.emotion} ${item.count}일`).join(' · ')}이 대표 감정으로 기록됐어요. 간단한 자가검사를 권해요.</p></div>
    <div className="invitation-actions">{items.map(item => <button key={item.type} className="send-button" onClick={() => onStart(item.type)}>{item.type} 검사하기 →</button>)}<button className="outline-action" onClick={onLater}>오늘은 나중에</button></div>
  </section>
}

function RecordsView({ days, today, month, setMonth, historyError, onOpenChat, onOpenAssessment }) {
  const first = new Date(`${month}-01T00:00:00Z`)
  const year = first.getUTCFullYear(), monthIndex = first.getUTCMonth()
  const count = new Date(Date.UTC(year, monthIndex+1, 0)).getUTCDate()
  const blanks = first.getUTCDay()
  const weeks = Math.ceil((blanks+count)/7)
  const cells = Array.from({length: weeks*7}, (_,i) => i < blanks || i >= blanks+count ? null : `${month}-${String(i-blanks+1).padStart(2,'0')}`)
  const monthDays = Object.entries(days).filter(([key]) => key.startsWith(month) && key <= today)
  const observed = monthDays.filter(([,d]) => d.total).length
  const monthCounts = trackedEmotions.map(emotion => ({ emotion, count: monthDays.filter(([,d]) => d.counts[emotion] > 0).length }))
  function changeMonth(delta) {
    const next = new Date(Date.UTC(year, monthIndex+delta,1)).toISOString().slice(0,7)
    if (next <= today.slice(0,7)) setMonth(next)
  }
  return <section className="records-page">
    <div className="records-heading"><div><span className="section-kicker">MY MIND JOURNAL</span><h1>나의 마음 기록</h1><p>하루하루 대화 속에 담긴 감정을 돌아보세요.</p></div></div>
    {historyError && <div className="records-error" role="status"><span>서버 감정 기록을 불러오지 못했어요.</span><details><summary>오류 상세</summary><p>{historyError}</p></details></div>}
    <div className="records-layout">
      <section className="panel calendar-panel" aria-label="월별 감정 달력">
        <div className="calendar-heading"><div><span className="section-kicker">MONTHLY CALENDAR</span><h2>{year}년 {monthIndex+1}월</h2></div><div className="calendar-controls"><button onClick={() => changeMonth(-1)} aria-label="이전 달">‹</button><button onClick={() => setMonth(today.slice(0,7))}>이번 달</button><button onClick={() => changeMonth(1)} disabled={month >= today.slice(0,7)} aria-label="다음 달">›</button></div></div>
        <div className="calendar-legend">{emotionOptions.slice(0,5).map(e => <span key={e.value}><i className={`emotion-dot dot-${e.tone}`}/>{e.value}</span>)}</div>
        <div className="calendar-grid" style={{gridTemplateRows:`auto repeat(${weeks}, minmax(0, 1fr))`}}>
          {['일','월','화','수','목','금','토'].map((d,i) => <div key={d} className={`calendar-weekday weekday-${i}`}>{d}</div>)}
          {cells.map((key,i) => {
            if (!key) return <div className="calendar-blank" key={`blank-${i}`} />
            const day = days[key], future = key > today
            const canOpen = !future
            const hasRoom = key === today || Boolean(day?.hasChat)
            const label = `${dateLabel(key)} · ${day?.sorted.map(e => `${e} ${day.counts[e]}회`).join(', ') || (day?.hasChat ? '감정 미분류' : '기록 없음')} · ${future ? '미래 날짜' : key === today ? '오늘의 대화 열기' : day?.hasChat ? '지난 대화 열람' : '기록 확인'}`
            return <button type="button" key={key} disabled={!canOpen} title={label} aria-label={label} onClick={() => onOpenChat(key)} className={`calendar-day ${today === key ? 'is-today' : ''} ${future ? 'future' : ''} ${hasRoom ? 'has-room' : 'no-room'}`}>
              <span className="calendar-day-number">{Number(key.slice(-2))}{key === today && <small>오늘</small>}{day?.hasChat && <span className="room-marker" aria-hidden="true">◌</span>}</span>
              <span className="calendar-emotions">{day?.sorted.map(e => <span className={`calendar-emotion tone-${getEmotion(e).tone}`} key={e}><i className={`emotion-dot dot-${getEmotion(e).tone}`}/><span className="calendar-emotion-name">{e}</span></span>)}{!day?.total && day?.hasChat && <small>미분류</small>}</span>
            </button>
          })}
        </div>
        <p className="calendar-footnote">오늘 또는 지난 날짜를 누르면 기록을 확인할 수 있어요. 지난 대화는 읽기 전용이며 빈 날짜는 감정이 없다는 뜻이 아니에요.</p>
      </section>
      <div className="records-right-column">
      <section className="panel monthly-summary"><span className="section-kicker">MONTHLY SUMMARY</span><h2>{monthIndex+1}월의 감정</h2><p>기록된 날 {observed}일 · 감정이 나타난 일수</p>{monthCounts.map(({emotion,count}) => <div className="emotion-bar-row" key={emotion}><span>{getEmotion(emotion).emoji} {emotion}</span><div className="emotion-bar-track"><i className={`dot-${getEmotion(emotion).tone}`} style={{width:`${count/Math.max(1,observed)*100}%`}}/></div><strong>{count}일</strong></div>)}<p className="record-note">한 날짜에 여러 감정이 기록될 수 있어요. 감정 강도가 아닌 발생 일수예요.</p></section>
      <section className="panel self-check-panel" aria-labelledby="self-check-title">
        <span className="section-kicker">MIND HEALTH CHECK</span>
        <h2 id="self-check-title">마음 건강 자가검사</h2>
        <p>감정 기록과 관계없이 언제든 마음 상태를 확인할 수 있어요.</p>
        <div className="self-check-actions">
          <button type="button" className="self-check-button" onClick={() => onOpenAssessment('PHQ-9')}>
            <span className="self-check-icon tone-sadness" aria-hidden="true">🌧️</span>
            <span className="self-check-copy"><strong>우울 자가검사</strong><small>PHQ-9 · 9문항</small></span><span className="self-check-arrow" aria-hidden="true">→</span>
          </button>
          <button type="button" className="self-check-button" onClick={() => onOpenAssessment('GAD-7')}>
            <span className="self-check-icon tone-anxiety" aria-hidden="true">🌫️</span>
            <span className="self-check-copy"><strong>불안 자가검사</strong><small>GAD-7 · 7문항</small></span><span className="self-check-arrow" aria-hidden="true">→</span>
          </button>
        </div>
        <p className="record-note">검사 결과는 의학적 진단을 의미하지 않아요.</p>
      </section>
      </div>
    </div>
    <p className="records-privacy">대화와 감정 기록은 서버에 저장돼요. 이 브라우저에서 지난 기록을 열거나 삭제할 수 있어요.</p>
  </section>
}

// Independent Korean symptom wording for the prototype; use reviewed official Korean forms before clinical deployment.
const assessments = {
  'PHQ-9': {title:'우울 증상 확인', source:'https://www.gmhc.kr/selfCare.do?M=0201010000&S=S01&self_seq=1', questions:[
    '일상 활동에 대한 관심이나 즐거움이 줄어듦', '기분이 우울하거나 희망이 없다고 느낌', '잠들기 어렵거나 자주 깨거나 지나치게 많이 잠', '피곤하거나 기운이 부족함', '식욕이 줄거나 과식함', '스스로를 실패한 사람이라고 여기거나 자신 또는 가족을 실망시켰다고 느낌', '독서나 TV 시청 등에 집중하기 어려움', '다른 사람이 알아챌 정도로 움직임이나 말이 느려지거나 반대로 안절부절못하고 많이 움직임', '죽는 편이 낫겠다는 생각 또는 스스로를 해칠 생각이 듦']},
  'GAD-7': {title:'불안 증상 확인', source:'https://www.gmhc.kr/selfCare.do?M=0201020000&S=S01&self_seq=2', questions:[
    '긴장하거나 불안하고 초조함', '걱정을 멈추거나 조절하기 어려움', '여러 가지 일에 대해 과도하게 걱정함', '긴장을 풀고 편안해지기 어려움', '가만히 앉아 있기 힘들 정도로 안절부절못함', '쉽게 짜증이 나거나 예민해짐', '무언가 끔찍한 일이 생길 것 같아 두려움']},
}
const responseOptions = ['전혀 없음','며칠 동안','절반이 넘는 날','거의 매일']
function SafetyNotice() {
  return <div className="safety-notice" role="alert"><strong>지금 안전을 먼저 확인해 주세요.</strong><p>죽음이나 자해에 관한 생각을 경험했다면 총점에 관계없이 신뢰할 수 있는 사람이나 전문가에게 도움을 요청해 주세요. 지금 스스로를 해칠 위험이 있거나 안전을 유지하기 어렵다면 112 또는 119에 연락해 주세요.</p><a href="tel:109">자살예방상담전화 109</a></div>
}
function AssessmentView({type,onBack,onResult,backLabel}) {
  const test = assessments[type]
  const [answers,setAnswers] = useState({})
  const [result,setResult] = useState(null)
  const bodyRef = useRef(null)
  useEffect(() => { if (result && bodyRef.current) bodyRef.current.scrollTop = 0 }, [result])
  const complete = Object.keys(answers).length === test.questions.length
  const safety = type === 'PHQ-9' && (answers[8] || 0) > 0
  function submit(e) {
    e.preventDefault()
    if (!complete) return
    const value = {score:Object.values(answers).reduce((a,b)=>a+b,0),safety}
    setResult(value); onResult(value)
  }
  return <section className="assessment-page"><div className="assessment-heading"><button className="back-home-button" onClick={onBack}>← {backLabel}로</button><div className="records-heading"><div><span className="section-kicker">MIND HEALTH CHECK</span><h1>{test.title} ({type})</h1><p>지난 2주 동안 아래 증상을 얼마나 자주 경험했는지 선택해 주세요.</p></div></div></div>
    <div className="assessment-body" ref={bodyRef}>
    {result ? <section className="panel assessment-result"><span className="section-kicker">YOUR RESULT</span><h2>{type} 검사 결과</h2><div className="result-score">{result.score}<small> / {test.questions.length*3}점</small></div><h3>{result.score >= 10 ? '전문 상담을 권유해요' : '마음 상태를 계속 살펴볼게요'}</h3><p>{result.score >= 10 ? '정신건강 전문가와 현재의 어려움에 대해 이야기해 보는 것을 권해요.' : '점수가 10점 미만이더라도 힘든 마음이 지속되거나 일상생활에 어려움이 있다면 언제든 상담을 받을 수 있어요.'}</p>{result.safety && <SafetyNotice/>}<a className="record-open-button" href="https://www.mentalhealth.go.kr/" target="_blank" rel="noreferrer">정신건강 정보 및 상담기관 찾기 ↗</a><button className="outline-action" onClick={onBack}>{backLabel}로 돌아가기</button><p className="record-note">이 결과는 질환의 진단을 의미하지 않아요.</p></section> : <form onSubmit={submit} className="assessment-form"><div className="assessment-progress">응답 {Object.keys(answers).length} / {test.questions.length}</div>{test.questions.map((question,i) => <fieldset className="panel assessment-question" key={i}><legend>{i+1}. {question}</legend><div className="assessment-options">{responseOptions.map((label,value) => <label className={answers[i]===value?'selected':''} key={value}><input type="radio" name={`question-${i}`} checked={answers[i]===value} onChange={()=>setAnswers(old=>({...old,[i]:value}))} required/><span>{label}</span><small>{value}점</small></label>)}</div>{i===8 && safety && <SafetyNotice/>}</fieldset>)}<button className="record-open-button" type="submit" disabled={!complete}>검사 결과 확인하기 →</button></form>}
    </div><p className="record-note assessment-footnote">시범용 문항 표현 · 실제 서비스에서는 검토된 한국어판을 사용해 주세요. <a href={test.source} target="_blank" rel="noreferrer">공식 기관 자가검진 참고 ↗</a> · 답변은 서버나 브라우저 저장소에 저장하지 않아요.</p>
  </section>
}

function ChatView({
  message,
  setMessage,
  messages,
  pending,
  chatError,
  onSubmit,
  onChoosePrompt,
  onSelectEmotion,
  onSaveEmotion,
  onGoHome,
  readOnly, date, onToday, blocked, invitation, roomLoading, roomError, onReload,
}) {
  const bottomRef = useRef(null)
  useEffect(() => { if (!readOnly && messages.length) bottomRef.current?.scrollIntoView({block: 'nearest'}) }, [messages.length, pending, readOnly])
  return (
    <section className="chat-page" aria-label="마음 대화 채팅 화면">
      <div className="chat-page-heading">
        <button className="back-home-button" type="button" onClick={onGoHome}>
          <span>←</span> 마음 기록으로
        </button>
        <div className="chat-page-title">
          <span className="chat-title-mark">m</span>
          <div><h1>{readOnly ? '지난 마음 대화' : '오늘의 마음 대화'}</h1><p>{dateLabel(date, true)} · {readOnly ? '읽기 전용' : '하루 한 채팅방'}</p></div>
        </div>
        <span className="private-note"><span>♧</span> {readOnly ? '지난 대화는 수정할 수 없어요' : '오늘의 대화를 이어가요'}</span>
      </div>

      <div className={`chat-scroll-area ${messages.length === 0 ? 'is-empty' : ''}`}>
        {roomLoading ? <p className="record-note" role="status">대화를 불러오고 있어요…</p>
          : roomError ? <div className="chat-empty-state archive-empty">
            <p role="alert">{roomError}</p>
            <button type="button" className="outline-action" onClick={onReload}>다시 불러오기</button>
          </div>
          : messages.length === 0 && readOnly ? <div className="chat-empty-state archive-empty">
            <div className="empty-chat-mark">m</div>
            <h2>저장된 대화가 없어요.</h2>
            <button type="button" className="outline-action" onClick={onGoHome}>← 달력으로 돌아가기</button>
          </div> : messages.length === 0 ? (
          <div className="chat-empty-state">
            <div className="empty-chat-mark">m</div>
            <span className="section-kicker">A SAFE SPACE FOR YOUR MIND</span>
            <h2>오늘은 어떤 마음인가요?</h2>
            <p>기쁜 일도, 속상한 일도 괜찮아요.<br />지금 떠오르는 생각을 편안하게 들려주세요.</p>
            {pending && <p className="record-note" role="status">답변을 준비하고 있어요…</p>}
            <div className="chat-prompt-grid">
              {suggestedPrompts.map((prompt) => (
                <button type="button" key={prompt} onClick={() => onChoosePrompt(prompt)}>
                  <span>✧</span>{prompt}<b>↗</b>
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="chat-thread">
            {messages.map((item) => (
              <div className={`chat-message-row ${item.role === 'user' ? 'from-user' : 'from-assistant'}`} key={item.id}>
                {item.role === 'assistant' && <div className="assistant-avatar">m</div>}
                <div className="chat-message-content">
                  <span className="chat-speaker">{item.role === 'user' ? '나의 이야기' : 'Mind Care Space'}{item.role === 'assistant' && <small>AI 마음 파트너</small>}</span>
                  <div className={`chat-message-bubble ${item.role === 'user' ? 'user-bubble' : 'assistant-bubble'}`}>
                    {item.content}
                    {item.mode === 'DEMO' && <div className="demo-notice"><span>ⓘ</span> 테스트 응답입니다.</div>}
                  </div>

                  {item.role === 'assistant' && readOnly && <div className="archived-emotion">{item.confirmedEmotion ? '확인한 감정' : 'AI 추정 감정'}: {getEmotion(item.confirmedEmotion || item.suggestedEmotion).emoji} {item.confirmedEmotion || item.suggestedEmotion || '잘 모르겠어요'}</div>}
                  {item.role === 'assistant' && !readOnly && (
                    <div className="inline-emotion-panel">
                      <p className="emotion-question">지금 내 마음에 가까운 감정을 골라볼까요?</p>
                      <p className="emotion-subtitle">AI 추정: {item.suggestedEmotion || '잘 모르겠어요'} · 실제 마음과 가까운 감정을 선택해 수정할 수 있어요.</p>
                      <div className="emotion-grid">
                        {emotionOptions.map((emotion) => (
                          <button
                            className={`emotion-option ${item.selectedEmotion === emotion.value ? 'selected' : ''}`}
                            type="button"
                            key={emotion.value}
                            onClick={() => onSelectEmotion(item.id, emotion.value)}
                            aria-pressed={item.selectedEmotion === emotion.value}
                            disabled={Boolean(item.confirmedEmotion) || item.saving}
                          >
                            <span className={`emotion-emoji tone-${emotion.tone}`}>{emotion.emoji}</span>
                            <span className="emotion-name">{emotion.value}</span>
                            <span className="emotion-description">{emotion.description}</span>
                          </button>
                        ))}
                      </div>

                      {item.saveError && <div className="inline-error save-error" role="alert">{item.saveError}</div>}
                      <div className="emotion-save-row">
                        {item.confirmedEmotion ? (
                          <p className="saved-message" role="status"><span>✓</span>{item.confirmedEmotion === '잘 모르겠어요' ? '감정 판단을 보류했어요.' : `${item.confirmedEmotion} 감정을 기록했어요.`}</p>
                        ) : (
                          <p className="save-hint">감정은 정답이 없어요. 가장 가까운 마음을 선택해 보세요.</p>
                        )}
                        <button
                          className="save-button"
                          type="button"
                          onClick={() => onSaveEmotion(item.id)}
                          disabled={item.saving || !item.selectedEmotion || Boolean(item.confirmedEmotion)}
                        >
                          {item.saving ? '저장 중…' : item.confirmedEmotion ? '기록 완료' : '이 감정으로 기록하기'}
                          {!item.saving && !item.confirmedEmotion && <span>→</span>}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            ))}
            {pending && (
              <div className="chat-message-row from-assistant">
                <div className="assistant-avatar">m</div>
                <div className="chat-message-content">
                  <span className="chat-speaker">Mind Care Space <small>AI 마음 파트너</small></span>
                  <div className="chat-message-bubble assistant-bubble typing-bubble">
                    <span /><span /><span /> 이야기를 살펴보고 있어요.
                  </div>
                </div>
              </div>
            )}
            <div ref={bottomRef} />
          </div>
        )}
      </div>

      {invitation}
      {chatError && <div className="chat-error-banner" role="alert">{chatError}</div>}

      {readOnly ? <div className="archive-footer"><p>지난 날짜의 대화는 열람만 가능해요.</p><button className="outline-action" onClick={onToday}>오늘의 대화로 이동 →</button></div> : <div className="chat-composer-wrap">
        {messages.length === 0 && <p className="composer-helper">부담 갖지 말고, 한 문장부터 시작해도 좋아요.</p>}
        <form className="chat-composer" onSubmit={onSubmit}>
          <textarea
            id="message"
            value={message}
            onChange={(event) => setMessage(event.target.value)}
            placeholder="지금 마음속에 있는 이야기를 들려주세요..."
            rows={2}
            maxLength={1000}
            disabled={blocked}
          />
          <div className="chat-composer-bottom">
            <span className="character-count">{message.length} / 1,000</span>
            <button className="send-button" type="submit" disabled={blocked || !message.trim()}>
              {pending ? <><span className="loading-dot" /> 답변을 준비하고 있어요</> : <>보내기 <span>↑</span></>}
            </button>
          </div>
        </form>
        <p className="chat-disclaimer">대화와 감정은 서버에 저장돼요. 실제 AI 모드에서는 답변 생성을 위해 AI 서비스에도 대화 일부가 전송돼요. 공용 기기에서는 민감한 내용을 입력하지 마세요. Mind Care Space는 진단이나 치료를 대신하지 않아요. 긴급 위험 시 112·119, 자살예방상담전화 109.</p>
      </div>}
    </section>
  )
}
