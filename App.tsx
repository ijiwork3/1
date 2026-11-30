
import React, { useState, useCallback, useRef, useEffect } from 'react';
import AttendanceGrid from './components/AttendanceGrid';
import { MemberSettings, LinkManagement } from './components/SettingsPanel';
import Modal from './components/Modal';
import { AppConfig, TeamMember, WorkType } from './types';
import { WORK_TYPE_CONFIG } from './constants';

const STORAGE_KEY_CONFIG = 'aip_squad_config_v2';
const STORAGE_KEY_MEMBERS = 'aip_squad_members_v2';

const getInitialDates = () => {
  const today = new Date();
  const twoWeeksLater = new Date();
  twoWeeksLater.setDate(today.getDate() + 14);
  return {
    start: today.toISOString().split('T')[0],
    end: twoWeeksLater.toISOString().split('T')[0]
  };
};

function App() {
  const [config, setConfig] = useState<AppConfig>(() => {
    const saved = localStorage.getItem(STORAGE_KEY_CONFIG);
    const defaults = getInitialDates();
    return saved ? JSON.parse(saved) : {
      title: '', // Initial value set to empty string as requested
      emoji: '', 
      startDate: defaults.start,
      endDate: defaults.end,
    };
  });

  const [members, setMembers] = useState<TeamMember[]>(() => {
    const saved = localStorage.getItem(STORAGE_KEY_MEMBERS);
    if (saved) return JSON.parse(saved);
    return []; // Start empty
  });

  const [isEditingTitle, setIsEditingTitle] = useState(false);
  const [isEditingPeriod, setIsEditingPeriod] = useState(false);
  const [tempPeriod, setTempPeriod] = useState({ start: config.startDate, end: config.endDate });
  const [showRosterModal, setShowRosterModal] = useState(false);
  const [showLinkModal, setShowLinkModal] = useState(false);
  const [isSettingsDirty, setIsSettingsDirty] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const toastTimerRef = useRef<number | undefined>(undefined);

  const showToast = useCallback((message: string) => {
    window.clearTimeout(toastTimerRef.current);
    setToast(message);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 3000);
  }, []);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEY_CONFIG, JSON.stringify(config));
  }, [config]);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEY_MEMBERS, JSON.stringify(members));
  }, [members]);

  useEffect(() => {
    if (isEditingTitle && titleInputRef.current) {
      titleInputRef.current.focus();
      titleInputRef.current.select();
    }
  }, [isEditingTitle]);

  const handleUpdateStatus = useCallback((memberId: string, date: string, type: WorkType) => {
    setMembers(prev => prev.map(m => {
      if (m.id !== memberId) return m;
      return {
        ...m,
        leaves: {
          ...m.leaves,
          [date]: type
        }
      };
    }));
  }, []);

  // 드래그로 선택한 영역(여러 셀)을 한 번에 같은 상태로 변경
  const handleBulkUpdateStatus = useCallback((cells: { memberId: string; date: string }[], type: WorkType) => {
    if (cells.length === 0) return;
    const datesByMember = new Map<string, string[]>();
    cells.forEach(({ memberId, date }) => {
      const list = datesByMember.get(memberId);
      if (list) list.push(date);
      else datesByMember.set(memberId, [date]);
    });

    setMembers(prev => prev.map(m => {
      const dates = datesByMember.get(m.id);
      if (!dates) return m;
      const leaves = { ...m.leaves };
      dates.forEach(date => { leaves[date] = type; });
      return { ...m, leaves };
    }));
    showToast(`'${WORK_TYPE_CONFIG[type].label}' ${cells.length}칸 적용 완료!`);
  }, [showToast]);

  const handleTogglePeriodEdit = () => {
    if (!isEditingPeriod) {
      setTempPeriod({ start: config.startDate, end: config.endDate });
    }
    setIsEditingPeriod(!isEditingPeriod);
  };

  const handleSavePeriod = () => {
    setConfig({ ...config, startDate: tempPeriod.start, endDate: tempPeriod.end });
    setIsEditingPeriod(false);
  };

  const handleCloseRoster = () => {
    if (isSettingsDirty) {
      const confirmed = window.confirm('변경사항이 있습니다. 정말 취소할까요?');
      if (!confirmed) return;
    }
    setShowRosterModal(false);
    setIsSettingsDirty(false);
  };

  const handleSaveMembers = (newMembers: TeamMember[]) => {
    setMembers(newMembers);
    setShowRosterModal(false);
    setIsSettingsDirty(false);
  };

  const handleCopyLink = () => {
    const url = window.location.href;
    navigator.clipboard.writeText(url).then(() => {
      showToast('공유 링크가 복사되었습니다!');
    });
  };

  const displayTitle = config.title.trim() === '' ? '캘린더 이름' : config.title;

  return (
    <div className="min-h-screen bg-slate-100 flex flex-col font-sans selection:bg-indigo-100 selection:text-indigo-900 overflow-x-hidden transition-colors duration-700">
      <div className="max-w-[1280px] w-full mx-auto flex flex-col flex-1 px-4 sm:px-12 py-10 md:py-20">
        
        {toast && (
          <div className="fixed top-8 left-1/2 -translate-x-1/2 z-[200] animate-in fade-in slide-in-from-top-4 duration-300">
            <div className="bg-slate-900 text-white px-6 py-3 rounded-full shadow-2xl flex items-center gap-3">
              <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" className="text-emerald-400"><polyline points="20 6 9 17 4 12"/></svg>
              <span className="text-sm font-black tracking-tight">{toast}</span>
            </div>
          </div>
        )}

        <header className="px-4 sm:px-2 flex flex-col">
          <div className="flex items-center justify-between gap-4 flex-wrap">
            <div className="flex flex-col gap-1 flex-1 min-w-0">
              <span className="text-[10px] sm:text-xs font-black text-indigo-500 tracking-[0.25em] uppercase select-none mb-1">언제쉼?</span>
              <div className="flex items-center gap-3 sm:gap-5 group max-w-full">
                {isEditingTitle ? (
                  <div className="relative flex-1 animate-in fade-in slide-in-from-left-2 duration-300 flex items-center gap-3 max-w-full">
                    <input
                      ref={titleInputRef}
                      type="text"
                      value={config.title}
                      onChange={(e) => setConfig({ ...config, title: e.target.value })}
                      onKeyDown={(e) => e.key === 'Enter' && setIsEditingTitle(false)}
                      className="text-3xl sm:text-5xl font-black text-slate-900 tracking-tighter bg-transparent border-b-4 border-slate-900 px-0 py-1 outline-none flex-1 transition-all placeholder:text-slate-300 min-w-0"
                      placeholder="캘린더 이름"
                    />
                    <button 
                      onClick={() => setIsEditingTitle(false)}
                      className="flex-shrink-0 p-2 sm:p-2.5 bg-slate-900 text-white rounded-xl active:scale-90 transition-transform shadow-lg shadow-slate-200"
                      title="확인"
                    >
                      <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" className="sm:w-7 sm:h-7"><polyline points="20 6 9 17 4 12"/></svg>
                    </button>
                  </div>
                ) : (
                  <h1 
                    className={`text-3xl sm:text-5xl font-black tracking-tighter break-keep hover:cursor-text select-none flex items-center gap-4 group/h1 transition-colors min-w-0 overflow-hidden ${config.title.trim() === '' ? 'text-slate-300' : 'text-slate-900'}`} 
                    onClick={() => setIsEditingTitle(true)}
                  >
                    <span className="truncate">{displayTitle}</span>
                    <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className="flex-shrink-0 text-slate-300 transition-all opacity-100 group-hover/h1:text-indigo-400 sm:w-7 sm:h-7"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/><path d="m15 5 4 4"/></svg>
                  </h1>
                )}
              </div>
            </div>

            <button 
              onClick={() => setShowLinkModal(true)}
              className="flex items-center gap-2 px-3 py-2 sm:px-4 sm:py-2 bg-white border border-slate-200 rounded-xl font-bold text-slate-600 hover:text-indigo-600 hover:border-indigo-200 hover:shadow-lg transition-all active:scale-95 group/link"
            >
              <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className="text-slate-400 group-hover/link:text-indigo-500 transition-colors sm:w-5 sm:h-5"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>
              <span className="text-sm">링크 관리</span>
            </button>
          </div>

          <div className="h-6 sm:h-8" />

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-6 py-2">
            <div className="flex items-center gap-3 min-w-0 overflow-hidden">
              {isEditingPeriod ? (
                <div className="flex flex-wrap items-center gap-2 animate-in fade-in slide-in-from-left-1 duration-300 max-w-full">
                  <div className="flex items-center gap-1.5 sm:gap-2 min-w-0 overflow-hidden">
                    <input
                      type="date"
                      value={tempPeriod.start}
                      onChange={(e) => setTempPeriod({ ...tempPeriod, start: e.target.value })}
                      className="min-w-0 px-2 sm:px-3 py-2 bg-white border border-slate-200 rounded-xl text-sm sm:text-lg font-bold outline-none focus:ring-2 focus:ring-indigo-500/20"
                    />
                    <span className="text-slate-300 font-bold">—</span>
                    <input
                      type="date"
                      value={tempPeriod.end}
                      onChange={(e) => setTempPeriod({ ...tempPeriod, end: e.target.value })}
                      className="min-w-0 px-2 sm:px-3 py-2 bg-white border border-slate-200 rounded-xl text-sm sm:text-lg font-bold outline-none focus:ring-2 focus:ring-indigo-500/20"
                    />
                  </div>
                  <div className="flex gap-2 flex-shrink-0">
                    <button onClick={handleSavePeriod} className="p-2 sm:p-2.5 bg-slate-900 text-white rounded-xl active:scale-90 transition-transform"><svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" className="sm:w-5 sm:h-5"><polyline points="20 6 9 17 4 12"/></svg></button>
                    <button onClick={() => setIsEditingPeriod(false)} className="p-2 sm:p-2.5 bg-slate-200 text-slate-600 rounded-xl active:scale-90 transition-transform"><svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" className="sm:w-5 sm:h-5"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg></button>
                  </div>
                </div>
              ) : (
                <div className="flex items-center gap-3 group/period overflow-hidden cursor-pointer" onClick={handleTogglePeriodEdit}>
                  <p className="text-xl sm:text-2xl font-bold text-slate-400 tracking-tight leading-none whitespace-nowrap group-hover/period:text-slate-600 transition-colors">
                    {config.startDate.replace(/-/g, '.')} — {config.endDate.replace(/-/g, '.')}
                  </p>
                  <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className="text-slate-300 opacity-100 transition-all sm:w-5 sm:h-5 flex-shrink-0"><rect width="18" height="18" x="3" y="4" rx="2" ry="2"/><line x1="16" x2="16" y1="2" y2="6"/><line x1="8" x2="8" y1="2" y2="6"/><line x1="3" x2="21" y1="10" y2="10"/></svg>
                </div>
              )}
            </div>
            
            {!isEditingPeriod && members.length > 0 && (
              <button 
                onClick={() => setShowRosterModal(true)}
                className="flex items-center justify-center gap-2 px-5 py-3 sm:px-6 sm:py-3.5 bg-white text-slate-600 border border-slate-200 rounded-2xl font-black hover:bg-slate-50 hover:text-slate-900 transition-all shadow-[0_4px_12px_rgba(0,0,0,0.03)] active:scale-95 text-base sm:text-lg tracking-tight group"
              >
                <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className="text-slate-400 group-hover:text-indigo-500 transition-colors sm:w-5 sm:h-5"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/></svg>
                팀원 관리
              </button>
            )}
          </div>
        </header>

        <div className="h-4 sm:h-6" />

        <Modal isOpen={showRosterModal} onClose={handleCloseRoster} title="팀원 관리">
          <MemberSettings initialMembers={members} onSave={handleSaveMembers} onCancel={handleCloseRoster} onDirtyChange={setIsSettingsDirty} />
        </Modal>

        <Modal isOpen={showLinkModal} onClose={() => setShowLinkModal(false)} title="링크 관리">
          <LinkManagement 
            config={config} 
            onUpdateConfig={setConfig} 
            onCopyLink={handleCopyLink} 
            onClose={() => setShowLinkModal(false)}
          />
        </Modal>

        <main className="flex-1 bg-white rounded-3xl shadow-[0_20px_60px_rgba(0,0,0,0.05)] border border-slate-200/60 overflow-hidden ring-1 ring-black/5 mb-5 min-h-[480px] max-h-[2000px] h-full flex flex-col mx-2 sm:mx-0">
          <AttendanceGrid 
            startDate={config.startDate}
            endDate={config.endDate}
            members={members}
            onUpdateStatus={handleUpdateStatus}
            onBulkUpdateStatus={handleBulkUpdateStatus}
            onOpenRoster={() => setShowRosterModal(true)}
          />
        </main>

        <footer className="mt-auto pt-16 pb-6 text-center flex flex-col items-center gap-1.5 select-none">
          <p className="font-black text-slate-400 text-sm tracking-tighter italic opacity-80">EonjeSwim?</p>
          <p className="font-black text-slate-300 text-[10px] tracking-[0.3em] uppercase">made by jhlee</p>
        </footer>
      </div>
    </div>
  );
}

export default App;
