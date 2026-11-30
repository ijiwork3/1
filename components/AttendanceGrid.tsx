
import React, { useMemo, useState, useRef, useEffect, useLayoutEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { TeamMember, WorkType } from '../types';
import { getDatesInRange, formatDateKR, getDayStatus, getCellStyles, getCellLabel, getCellTextColor } from '../utils/scheduleUtils';
import { WORK_TYPE_CONFIG } from '../constants';

export interface CellRef {
  memberId: string;
  date: string;
}

interface AttendanceGridProps {
  startDate: string;
  endDate: string;
  members: TeamMember[];
  onUpdateStatus: (memberId: string, date: string, type: WorkType) => void;
  /** 드래그로 선택한 여러 셀을 한 번에 변경. 없으면 onUpdateStatus를 셀마다 호출 */
  onBulkUpdateStatus?: (cells: CellRef[], type: WorkType) => void;
  onOpenRoster?: () => void;
}

/** 행(팀원) / 열(날짜) 인덱스 */
interface CellPos { r: number; c: number }
interface CellRange { anchor: CellPos; focus: CellPos }
interface Box { top: number; left: number; width: number; height: number }
/** 선택 프레임 + 고정 열/헤더 아래로 들어간 만큼 잘라낼 크기 */
interface MarqueeBox extends Box { clipLeft: number; clipTop: number }

const HIDDEN_STYLE: React.CSSProperties = { opacity: 0, visibility: 'hidden' };

const SELECTABLE_TYPES = (Object.keys(WORK_TYPE_CONFIG) as WorkType[]).filter(
  (type) => type !== WorkType.NONE && type !== WorkType.HOLIDAY
);

// 기본 커서(index.html)와 같은 화살표 실루엣 — 하단 힌트 아이콘에도 사용
const CURSOR_ARROW_PATH = 'M6.5 4.5 L6.5 21.5 L10.8 17.6 L13.6 24 L17 22.5 L14.2 16.2 L20 15.9 Z';

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), Math.max(min, max));

/** 앵커 요소 아래(공간이 없으면 위)에 띄우고, 화면 밖으로 나가지 않게 보정 */
const placeFloating = (anchor: DOMRect, size: DOMRect): React.CSSProperties => {
  const viewportWidth = window.innerWidth;
  const viewportHeight = window.innerHeight;
  const spacing = 8;
  const viewportPadding = 16;

  let top = anchor.bottom + spacing;
  let left = anchor.left + anchor.width / 2 - size.width / 2;

  // Flip logic: if it goes below screen, show above cell
  const bottomEdge = top + size.height;
  if (bottomEdge > viewportHeight - viewportPadding) {
    const flippedTop = anchor.top - size.height - spacing;
    if (flippedTop >= viewportPadding) {
      top = flippedTop;
    } else {
      top = Math.max(viewportPadding, viewportHeight - size.height - viewportPadding);
    }
  }

  // Horizontal boundary clamp
  if (left < viewportPadding) {
    left = viewportPadding;
  } else if (left + size.width > viewportWidth - viewportPadding) {
    left = viewportWidth - size.width - viewportPadding;
  }

  return {
    position: 'fixed',
    top: `${top}px`,
    left: `${left}px`,
    opacity: 1,
    visibility: 'visible'
  };
};

/** 선택 영역을 가리지 않도록 영역 옆에 띄움. 좌/우 어느 쪽에도 공간이 없으면 null */
const placeBeside = (area: DOMRect, focus: DOMRect, size: DOMRect, preferRight: boolean): React.CSSProperties | null => {
  const gap = 14;
  const viewportPadding = 16;
  const rightX = area.right + gap;
  const leftX = area.left - gap - size.width;
  const fitsRight = rightX + size.width <= window.innerWidth - viewportPadding;
  const fitsLeft = leftX >= viewportPadding;

  let left: number | null;
  if (preferRight) left = fitsRight ? rightX : fitsLeft ? leftX : null;
  else left = fitsLeft ? leftX : fitsRight ? rightX : null;
  if (left === null) return null;

  const top = clamp(
    focus.top + focus.height / 2 - size.height / 2,
    viewportPadding,
    window.innerHeight - size.height - viewportPadding
  );
  return { position: 'fixed', top: `${top}px`, left: `${left}px`, opacity: 1, visibility: 'visible' };
};

const AttendanceGrid: React.FC<AttendanceGridProps> = ({
  startDate,
  endDate,
  members,
  onUpdateStatus,
  onBulkUpdateStatus,
  onOpenRoster
}) => {
  const dates = useMemo(() => getDatesInRange(startDate, endDate), [startDate, endDate]);
  // 주말/공휴일은 수정할 수 없는 열
  const editableCols = useMemo(
    () => dates.map((date) => {
      const status = getDayStatus(date, {});
      return !(status.isWeekend || status.isHoliday);
    }),
    [dates]
  );

  const [activeCell, setActiveCell] = useState<{ memberId: string, date: string, element: HTMLElement } | null>(null);
  const [popoverStyle, setPopoverStyle] = useState<React.CSSProperties>(HIDDEN_STYLE);
  const popoverRef = useRef<HTMLDivElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);

  // ── 드래그 영역 선택 ─────────────────────────────────────────
  const [range, setRange] = useState<CellRange | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [marquee, setMarquee] = useState<MarqueeBox | null>(null);
  const [bulkStyle, setBulkStyle] = useState<React.CSSProperties>(HIDDEN_STYLE);
  const gridRef = useRef<HTMLDivElement>(null);
  const bulkRef = useRef<HTMLDivElement>(null);
  const chipRef = useRef<HTMLDivElement>(null);
  const pointerRef = useRef({ x: 0, y: 0 });
  const pressCleanupRef = useRef<(() => void) | null>(null);
  const suppressClickRef = useRef(false);

  const bounds = useMemo(() => {
    if (!range) return null;
    return {
      r0: Math.min(range.anchor.r, range.focus.r),
      r1: Math.max(range.anchor.r, range.focus.r),
      c0: Math.min(range.anchor.c, range.focus.c),
      c1: Math.max(range.anchor.c, range.focus.c),
    };
  }, [range]);

  const selection = useMemo(() => {
    if (!bounds) return null;
    const cells: CellRef[] = [];
    let skipped = 0;
    for (let r = bounds.r0; r <= bounds.r1; r++) {
      const member = members[r];
      if (!member) continue;
      for (let c = bounds.c0; c <= bounds.c1; c++) {
        if (editableCols[c]) cells.push({ memberId: member.id, date: dates[c] });
        else skipped++;
      }
    }
    return {
      cells,
      skipped,
      rows: bounds.r1 - bounds.r0 + 1,
      cols: bounds.c1 - bounds.c0 + 1,
    };
  }, [bounds, members, dates, editableCols]);

  const showBulk = !!selection && !isDragging && selection.cells.length > 0;

  const updatePopoverPosition = useCallback(() => {
    if (activeCell && popoverRef.current) {
      setPopoverStyle(
        placeFloating(activeCell.element.getBoundingClientRect(), popoverRef.current.getBoundingClientRect())
      );
    }
  }, [activeCell]);

  useLayoutEffect(() => {
    updatePopoverPosition();
  }, [updatePopoverPosition]);

  useEffect(() => {
    const handleScroll = () => {
      if (activeCell) {
        updatePopoverPosition();
      }
    };

    const handleClickOutside = (event: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(event.target as Node)) {
        const target = event.target as HTMLElement;
        if (!target.closest('.attendance-cell-active')) {
          setActiveCell(null);
        }
      }
    };

    if (activeCell) {
      document.addEventListener('mousedown', handleClickOutside);
      // Listen to scroll events on both window and the grid container to update position
      window.addEventListener('scroll', handleScroll, true);
      const container = scrollContainerRef.current;
      if (container) {
        container.addEventListener('scroll', handleScroll);
      }
    }

    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      window.removeEventListener('scroll', handleScroll, true);
      const container = scrollContainerRef.current;
      if (container) {
        container.removeEventListener('scroll', handleScroll);
      }
    };
  }, [activeCell, updatePopoverPosition]);

  // 선택 프레임: 시작/끝 셀의 위치를 그리드 래퍼 기준 좌표로 계산 (스크롤과 함께 움직임)
  const measureMarquee = useCallback(() => {
    const wrap = gridRef.current;
    if (!wrap || !bounds) {
      setMarquee(null);
      return;
    }
    const first = wrap.querySelector<HTMLElement>(`td[data-r="${bounds.r0}"][data-c="${bounds.c0}"]`);
    const last = wrap.querySelector<HTMLElement>(`td[data-r="${bounds.r1}"][data-c="${bounds.c1}"]`);
    if (!first || !last) {
      setMarquee(null);
      return;
    }
    const w = wrap.getBoundingClientRect();
    const a = first.getBoundingClientRect();
    const b = last.getBoundingClientRect();
    const scroller = scrollContainerRef.current;
    const stickyRight = scroller?.querySelector('thead th')?.getBoundingClientRect().right ?? w.left;
    const headerBottom = scroller?.querySelector('thead')?.getBoundingClientRect().bottom ?? w.top;
    const left = a.left - w.left;
    const top = a.top - w.top;
    const next: MarqueeBox = {
      left,
      top,
      width: b.right - a.left,
      height: b.bottom - a.top,
      // 고정된 팀원 열/헤더 밑으로 스크롤된 부분은 프레임도 함께 잘라냄
      clipLeft: Math.max(0, stickyRight - w.left - left),
      clipTop: Math.max(0, headerBottom - w.top - top),
    };
    setMarquee((prev) =>
      prev &&
      prev.left === next.left && prev.top === next.top && prev.width === next.width && prev.height === next.height &&
      prev.clipLeft === next.clipLeft && prev.clipTop === next.clipTop
        ? prev
        : next
    );
  }, [bounds]);

  useLayoutEffect(() => {
    measureMarquee();
  }, [measureMarquee, dates, members]);

  useEffect(() => {
    if (!bounds) return;
    const scroller = scrollContainerRef.current;
    window.addEventListener('resize', measureMarquee);
    scroller?.addEventListener('scroll', measureMarquee);
    return () => {
      window.removeEventListener('resize', measureMarquee);
      scroller?.removeEventListener('scroll', measureMarquee);
    };
  }, [bounds, measureMarquee]);

  // 일괄 변경 패널 위치: 선택 영역 옆(마우스를 놓은 쪽 우선), 자리가 없으면 마지막 셀 아래/위
  const updateBulkPosition = useCallback(() => {
    const wrap = gridRef.current;
    const panel = bulkRef.current;
    if (!showBulk || !range || !bounds || !panel || !wrap) return;

    const cellAt = (r: number, c: number) => wrap.querySelector<HTMLElement>(`td[data-r="${r}"][data-c="${c}"]`);
    const focusEl = cellAt(range.focus.r, range.focus.c);
    const firstEl = cellAt(bounds.r0, bounds.c0);
    const lastEl = cellAt(bounds.r1, bounds.c1);
    if (!focusEl || !firstEl || !lastEl) return;

    const focusRect = focusEl.getBoundingClientRect();
    const first = firstEl.getBoundingClientRect();
    const last = lastEl.getBoundingClientRect();
    // 등장 애니메이션(scale)의 영향을 받지 않도록 레이아웃 크기로 계산
    const size = new DOMRect(0, 0, panel.offsetWidth, panel.offsetHeight);

    // 스크롤 영역 밖으로 잘린 부분은 제외한 "보이는" 선택 영역
    const visible = scrollContainerRef.current?.getBoundingClientRect();
    const area = new DOMRect(
      Math.max(first.left, visible?.left ?? first.left),
      first.top,
      Math.min(last.right, visible?.right ?? last.right) - Math.max(first.left, visible?.left ?? first.left),
      last.bottom - first.top
    );

    const beside = placeBeside(area, focusRect, size, range.focus.c >= range.anchor.c);
    setBulkStyle(beside ?? placeFloating(focusRect, size));
  }, [showBulk, range, bounds]);

  useLayoutEffect(() => {
    updateBulkPosition();
  }, [updateBulkPosition]);

  useEffect(() => {
    if (!showBulk) {
      setBulkStyle(HIDDEN_STYLE);
      return;
    }
    window.addEventListener('scroll', updateBulkPosition, true);
    window.addEventListener('resize', updateBulkPosition);
    return () => {
      window.removeEventListener('scroll', updateBulkPosition, true);
      window.removeEventListener('resize', updateBulkPosition);
    };
  }, [showBulk, updateBulkPosition]);

  // 커서를 따라다니는 칩 위치 (React 리렌더 없이 transform만 갱신)
  const placeChip = useCallback(() => {
    const el = chipRef.current;
    if (!el) return;
    const { x, y } = pointerRef.current;
    const width = el.offsetWidth;
    const left = x + 20 + width > window.innerWidth - 8 ? x - 20 - width : x + 20;
    el.style.transform = `translate3d(${left}px, ${y + 22}px, 0)`;
  }, []);

  useLayoutEffect(() => {
    if (isDragging) placeChip();
  }, [isDragging, selection, placeChip]);

  // 드래그 중에는 문서 전체에 드래그 커서 적용 (index.html의 .aip-dragging)
  useEffect(() => {
    document.documentElement.classList.toggle('aip-dragging', isDragging);
    return () => document.documentElement.classList.remove('aip-dragging');
  }, [isDragging]);

  // 구조(기간/인원)가 바뀌면 영역 선택 해제
  useEffect(() => {
    setRange(null);
  }, [dates, members.length]);

  // 영역이 선택된 동안: 바깥 클릭 / Esc로 해제
  useEffect(() => {
    if (!range && !isDragging) return;

    const handlePointerDown = (event: PointerEvent) => {
      if (isDragging) return;
      if (bulkRef.current?.contains(event.target as Node)) return;
      setRange(null);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      pressCleanupRef.current?.();
      setRange(null);
    };

    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [range, isDragging]);

  useEffect(() => () => pressCleanupRef.current?.(), []);

  /** 포인터 좌표 → 셀 인덱스. 고정된 팀원 열/헤더 위로 벗어나도 가장자리 셀로 보정 */
  const hitTestCell = (x: number, y: number): CellPos | null => {
    const scroller = scrollContainerRef.current;
    const table = scroller?.querySelector('table');
    if (!scroller || !table) return null;

    const rect = scroller.getBoundingClientRect();
    const tableRect = table.getBoundingClientRect();
    const stickyW = scroller.querySelector('thead th')?.getBoundingClientRect().width ?? 0;
    const stickyH = scroller.querySelector('thead')?.getBoundingClientRect().height ?? 0;

    const cx = clamp(x, rect.left + stickyW + 4, Math.min(rect.right - 20, tableRect.right - 2));
    const cy = clamp(y, Math.max(rect.top + stickyH + 4, 4), Math.min(tableRect.bottom - 2, window.innerHeight - 4));

    const td = document.elementFromPoint(cx, cy)?.closest<HTMLElement>('td[data-r]');
    if (!td) return null;
    return { r: Number(td.dataset.r), c: Number(td.dataset.c) };
  };

  const handleCellPointerDown = (e: React.PointerEvent<HTMLTableCellElement>, r: number, c: number) => {
    // 마우스/펜만 드래그 선택 (터치는 스크롤과 충돌하므로 기존 탭 동작 유지)
    if (e.pointerType === 'touch' || e.button !== 0) return;

    pressCleanupRef.current?.();

    const anchor: CellPos = { r, c };
    let started = false;
    let raf = 0;
    pointerRef.current = { x: e.clientX, y: e.clientY };

    const frame = () => {
      const scroller = scrollContainerRef.current;
      const { x, y } = pointerRef.current;

      // 가장자리 근처에서는 자동 스크롤
      if (started && scroller) {
        const rect = scroller.getBoundingClientRect();
        const stickyW = scroller.querySelector('thead th')?.getBoundingClientRect().width ?? 0;
        const edge = 56;
        const speed = (distance: number) => Math.min(28, Math.ceil(distance / 3));

        const rightLimit = rect.right - edge;
        const leftLimit = rect.left + stickyW + edge;
        if (x > rightLimit) scroller.scrollLeft += speed(x - rightLimit);
        else if (x < leftLimit) scroller.scrollLeft -= speed(leftLimit - x);

        if (y > window.innerHeight - edge) window.scrollBy(0, speed(y - (window.innerHeight - edge)));
        else if (y < edge) window.scrollBy(0, -speed(edge - y));
      }

      const hit = hitTestCell(x, y);
      if (hit) {
        if (!started && (hit.r !== anchor.r || hit.c !== anchor.c)) {
          started = true;
          setIsDragging(true);
          setActiveCell(null);
        }
        if (started) {
          setRange((prev) =>
            prev && prev.anchor.r === anchor.r && prev.anchor.c === anchor.c && prev.focus.r === hit.r && prev.focus.c === hit.c
              ? prev
              : { anchor, focus: hit }
          );
        }
      }
      raf = requestAnimationFrame(frame);
    };

    const handleMove = (ev: PointerEvent) => {
      pointerRef.current = { x: ev.clientX, y: ev.clientY };
      if (started) placeChip();
    };

    const finish = (cancelled: boolean) => {
      cancelAnimationFrame(raf);
      document.removeEventListener('pointermove', handleMove);
      document.removeEventListener('pointerup', handleUp);
      document.removeEventListener('pointercancel', handleCancel);
      pressCleanupRef.current = null;

      if (!started) return; // 그냥 클릭 → 기존 팝오버 동작
      setIsDragging(false);
      // 드래그가 끝난 직후 발생하는 click은 무시
      suppressClickRef.current = true;
      window.setTimeout(() => { suppressClickRef.current = false; }, 0);
      // 한 칸으로 돌아왔거나 취소된 경우 선택 해제
      setRange((prev) =>
        cancelled || !prev || (prev.anchor.r === prev.focus.r && prev.anchor.c === prev.focus.c) ? null : prev
      );
    };
    const handleUp = () => finish(false);
    const handleCancel = () => finish(true);

    document.addEventListener('pointermove', handleMove);
    document.addEventListener('pointerup', handleUp);
    document.addEventListener('pointercancel', handleCancel);
    pressCleanupRef.current = () => finish(true);
    raf = requestAnimationFrame(frame);
  };

  const applyBulk = (type: WorkType) => {
    if (!selection || selection.cells.length === 0) return;
    if (onBulkUpdateStatus) {
      onBulkUpdateStatus(selection.cells, type);
    } else {
      selection.cells.forEach(({ memberId, date }) => onUpdateStatus(memberId, date, type));
    }
    setRange(null);
  };

  const formatName = (name: string) => {
    const hasCJK = /[가-힣ㄱ-ㅎㅏ-ㅣぁ-ゔァ-ヴー々〆〤一-龥]/.test(name);
    const limit = hasCJK ? 5 : 10;

    const chunks = [];
    for (let i = 0; i < name.length; i += limit) {
      chunks.push(name.slice(i, i + limit));
    }
    return (
      <div className="flex flex-col items-center justify-center">
        {chunks.map((chunk, i) => (
          <div key={i} className="whitespace-nowrap">{chunk}</div>
        ))}
      </div>
    );
  };

  const handleCellClick = (e: React.MouseEvent<HTMLTableCellElement>, memberId: string, date: string, isCalendarHoliday: boolean) => {
    if (isCalendarHoliday) return;
    if (suppressClickRef.current) return;

    setRange(null);
    if (activeCell?.memberId === memberId && activeCell?.date === date) {
      setActiveCell(null);
    } else {
      const element = e.currentTarget;
      setPopoverStyle(HIDDEN_STYLE);
      setActiveCell({ memberId, date, element });
    }
  };

  if (members.length === 0) {
    return (
      <div className="flex-1 py-20 md:py-32 px-6 flex flex-col items-center justify-center text-center">
        <div className="w-16 h-16 md:w-20 md:h-20 bg-slate-50 rounded-full flex items-center justify-center mb-6 text-slate-200">
          <svg xmlns="http://www.w3.org/2000/svg" width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><line x1="19" x2="19" y1="8" y2="14"/><line x1="16" x2="22" y1="11" y2="11"/></svg>
        </div>
        <p className="text-xl md:text-2xl font-black text-slate-300 tracking-tight mb-8 break-keep">아무도 등록되지 않았어요.</p>
        <button
          onClick={onOpenRoster}
          className="w-full max-w-[240px] px-8 py-4 bg-slate-900 text-white rounded-2xl font-black hover:bg-black transition-all shadow-xl shadow-slate-200 active:scale-95 text-lg"
        >
          팀원 추가하기
        </button>
      </div>
    );
  }

  if (dates.length === 0) {
    return (
      <div className="flex-1 py-32 px-6 flex items-center justify-center text-center">
        <p className="text-3xl md:text-5xl font-black text-slate-200 tracking-tighter uppercase break-keep">지정된 일정이 없습니다</p>
      </div>
    );
  }

  const isMultiCell = !!selection && selection.cells.length + selection.skipped > 1;

  return (
    <div className="w-full flex-1 flex flex-col relative bg-white h-full">
      <div ref={scrollContainerRef} className="overflow-auto custom-scrollbar flex-1 aip-cursor">
        <div ref={gridRef} className="inline-block min-w-full align-middle pb-6 relative">
          <table className="min-w-full min-w-[400px] divide-y divide-slate-100 border-collapse table-fixed">
            <thead className="bg-slate-50/80 backdrop-blur-md sticky top-0 z-20">
              <tr>
                <th scope="col" className="sticky left-0 z-30 bg-slate-50 py-7 pl-5 pr-5 text-center text-lg font-black text-slate-500 uppercase tracking-widest border-b border-r border-slate-100/50 shadow-[15px_0_30px_-15px_rgba(0,0,0,0.05)] w-[100px] md:w-[160px]">
                  팀원
                </th>
                {dates.map((date) => {
                   const formatted = formatDateKR(date);
                   const isWeekend = formatted.includes('일') || formatted.includes('토');
                   return (
                    <th key={date} scope="col" className={`px-1 py-7 text-center text-lg font-black border-b border-slate-100/50 min-w-[60px] md:min-w-[80px] whitespace-nowrap transition-colors ${isWeekend ? 'text-rose-400 bg-rose-50/30' : 'text-slate-400'}`}>
                        <div className="flex flex-col gap-1">
                            <span className="leading-none tracking-tight">{formatted.split('(')[0]}</span>
                            <span className="opacity-70 text-slate-500 text-base font-black uppercase tracking-widest">{formatted.split('(')[1].replace(')', '')}</span>
                        </div>
                    </th>
                   );
                })}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 bg-white">
              {members.map((member, rIdx) => (
                <tr key={member.id} className="hover:bg-slate-50/40 transition-colors group/row">
                  <td className="sticky left-0 z-10 bg-white py-6 pl-5 pr-5 text-xl font-black text-slate-800 border-r border-slate-100 shadow-[15px_0_30px_-15px_rgba(0,0,0,0.05)] group-hover/row:bg-slate-50 transition-all duration-300 text-center">
                    <div className="flex justify-center transition-transform duration-300 group-hover/row:translate-x-1 leading-tight">
                      {formatName(member.name)}
                    </div>
                  </td>
                  {dates.map((date, cIdx) => {
                    const status = getDayStatus(date, member.leaves);
                    const isCalendarHoliday = status.isWeekend || status.isHoliday;
                    const colorClass = getCellStyles(status.workType);
                    const textColorClass = getCellTextColor(status.workType);
                    const label = getCellLabel(status.workType);
                    const isActive = activeCell?.memberId === member.id && activeCell?.date === date;

                    return (
                      <td
                        key={date}
                        data-r={rIdx}
                        data-c={cIdx}
                        className={`select-none px-1 md:px-1.5 py-1.5 md:py-2 text-center border-r border-slate-50 last:border-r-0 h-16 md:h-20 relative transition-all ${isCalendarHoliday ? '' : 'aip-cursor-cell group/cell'} ${isActive ? 'attendance-cell-active' : ''}`}
                        onPointerDown={isCalendarHoliday ? undefined : (e) => handleCellPointerDown(e, rIdx, cIdx)}
                        onClick={(e) => handleCellClick(e, member.id, date, isCalendarHoliday)}
                      >
                         <div className={`w-full h-full rounded-xl flex items-center justify-center text-base font-black transition-all duration-300 ease-out border-2 border-transparent ${colorClass} ${textColorClass}
                          ${!isCalendarHoliday && !isDragging ? 'group-hover/cell:scale-[1.08] group-hover/cell:shadow-xl group-hover/cell:shadow-indigo-100 group-hover/cell:z-10 group-active:scale-95' : ''}
                          ${isActive ? 'scale-[1.08] shadow-2xl shadow-indigo-200 ring-2 ring-indigo-400 z-10' : ''}`}>
                           {label}
                         </div>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>

          {/* 선택 영역 프레임: 드래그 중엔 점선, 놓으면 실선 + 모서리 핸들 */}
          {marquee && isMultiCell && (
            <div
              className={`aip-fade absolute z-[5] pointer-events-none rounded-[1.25rem] border-2 transition-[background-color,box-shadow] duration-200 ${
                isDragging
                  ? 'border-dashed border-indigo-400 bg-indigo-500/[0.07]'
                  : 'border-solid border-indigo-500 bg-indigo-500/[0.09] shadow-[0_0_0_5px_rgba(99,102,241,0.10),0_24px_48px_-16px_rgba(79,70,229,0.35)]'
              }`}
              style={{
                left: marquee.left,
                top: marquee.top,
                width: marquee.width,
                height: marquee.height,
                clipPath: `inset(${marquee.clipTop > 0 ? marquee.clipTop : -48}px -48px -48px ${marquee.clipLeft > 0 ? marquee.clipLeft : -48}px)`,
              }}
            >
              {!isDragging && (
                <>
                  <span className="absolute -top-[7px] -left-[7px] w-3 h-3 rounded-full bg-white border-2 border-indigo-500 shadow-sm" />
                  <span className="absolute -top-[7px] -right-[7px] w-3 h-3 rounded-full bg-white border-2 border-indigo-500 shadow-sm" />
                  <span className="absolute -bottom-[7px] -left-[7px] w-3 h-3 rounded-full bg-white border-2 border-indigo-500 shadow-sm" />
                  <span className="absolute -bottom-[7px] -right-[7px] w-3 h-3 rounded-full bg-white border-2 border-indigo-500 shadow-sm" />
                </>
              )}
            </div>
          )}
        </div>
      </div>

      {activeCell && createPortal(
        <div
          key={`${activeCell.memberId}-${activeCell.date}`}
          ref={popoverRef}
          className="fixed z-[999] bg-white/95 backdrop-blur-xl rounded-[1.75rem] shadow-[0_40px_80px_-20px_rgba(0,0,0,0.2)] border border-slate-200/50 p-4 flex flex-col gap-2 min-w-[210px] pointer-events-auto"
          style={popoverStyle}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="text-sm font-black text-slate-400 px-4 pb-2 border-b border-slate-100 mb-1 uppercase tracking-[0.2em] text-center select-none">근무 상태 변경</div>
          <div className="flex flex-col gap-1.5">
            {SELECTABLE_TYPES.map((type) => {
              const config = WORK_TYPE_CONFIG[type];
              const currentStatus = getDayStatus(activeCell.date, members.find(m => m.id === activeCell.memberId)?.leaves || {});
              return (
                <button
                  key={type}
                  onClick={() => {
                    onUpdateStatus(activeCell.memberId, activeCell.date, type);
                    setActiveCell(null);
                  }}
                  className={`flex items-center gap-3.5 px-4 py-3 rounded-2xl text-[17px] font-black hover:bg-slate-50 transition-all text-left group/btn active:scale-95 ${currentStatus.workType === type ? 'bg-indigo-50 text-indigo-700 ring-1 ring-indigo-100' : 'text-slate-600'}`}
                >
                  <div className={`w-5 h-5 rounded-md ${config.color} border-2 border-white/50 group-hover/btn:scale-110 transition-transform shadow-sm`}></div>
                  <span>{config.label}</span>
                  {currentStatus.workType === type && (
                    <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" className="ml-auto text-indigo-400"><polyline points="20 6 9 17 4 12"/></svg>
                  )}
                </button>
              );
            })}
          </div>
        </div>,
        document.body
      )}

      {/* 선택 영역 일괄 변경 패널 */}
      {showBulk && selection && createPortal(
        <div
          ref={bulkRef}
          className="aip-pop fixed z-[999] bg-white/95 backdrop-blur-xl rounded-[1.75rem] shadow-[0_40px_80px_-20px_rgba(0,0,0,0.2)] border border-slate-200/50 p-4 flex flex-col gap-2 min-w-[230px] pointer-events-auto"
          style={bulkStyle}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="px-4 pb-3 border-b border-slate-100 mb-1 text-center select-none">
            <div className="text-sm font-black text-slate-400 uppercase tracking-[0.2em]">선택 영역 변경</div>
            <div className="mt-2.5 inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-indigo-50 text-indigo-600 text-xs font-black tracking-tight">
              <span>{selection.rows}명</span>
              <span className="text-indigo-300">×</span>
              <span>{selection.cols}일</span>
              <span className="text-indigo-300">·</span>
              <span>{selection.cells.length}칸</span>
            </div>
            {selection.skipped > 0 && (
              <div className="mt-2 text-[11px] font-bold text-slate-400 tracking-tight">휴일 {selection.skipped}칸은 제외돼요</div>
            )}
          </div>
          <div className="flex flex-col gap-1.5">
            {SELECTABLE_TYPES.map((type) => {
              const config = WORK_TYPE_CONFIG[type];
              return (
                <button
                  key={type}
                  onClick={() => applyBulk(type)}
                  className="flex items-center gap-3.5 px-4 py-3 rounded-2xl text-[17px] font-black text-slate-600 hover:bg-slate-50 hover:text-slate-900 transition-all text-left group/btn active:scale-95"
                >
                  <div className={`w-5 h-5 rounded-md ${config.color} border-2 border-white/50 group-hover/btn:scale-110 transition-transform shadow-sm`}></div>
                  <span>{config.label}</span>
                </button>
              );
            })}
          </div>
          <button
            onClick={() => setRange(null)}
            className="mt-1 flex items-center justify-center gap-2 px-4 py-2.5 rounded-2xl text-[15px] font-black text-slate-400 hover:text-slate-600 hover:bg-slate-50 transition-all active:scale-95"
          >
            취소
            <kbd className="px-1.5 py-0.5 rounded-md bg-slate-100 text-[10px] font-black text-slate-400 tracking-wider">ESC</kbd>
          </button>
        </div>,
        document.body
      )}

      {/* 드래그 중 커서를 따라다니는 칩 */}
      {isDragging && selection && createPortal(
        <div ref={chipRef} className="fixed top-0 left-0 z-[1000] pointer-events-none" style={{ willChange: 'transform' }}>
          <div className="flex items-center gap-1.5 bg-slate-900 text-white pl-3 pr-3.5 py-1.5 rounded-full shadow-2xl text-xs font-black tracking-tight whitespace-nowrap">
            <span className="w-1.5 h-1.5 rounded-full bg-indigo-400" />
            <span>{selection.rows}명</span>
            <span className="text-slate-500">×</span>
            <span>{selection.cols}일</span>
            <span className="text-indigo-300 ml-0.5">{selection.cells.length}칸</span>
          </div>
        </div>,
        document.body
      )}

      {/* 사용 힌트 (마우스 환경) */}
      <div className="hidden md:flex items-center justify-center gap-2 pt-1 pb-3 text-[13px] font-black text-slate-300 tracking-tight select-none">
        <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="3 2 20 24" className="text-indigo-300"><path d={CURSOR_ARROW_PATH} fill="currentColor" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" /></svg>
        <span>칸을 드래그하면 여러 칸을 한 번에 바꿀 수 있어요</span>
      </div>
    </div>
  );
};

export default AttendanceGrid;
