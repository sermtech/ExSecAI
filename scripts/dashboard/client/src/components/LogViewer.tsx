import { useState, useEffect, useRef, useMemo } from 'react';
import { Pause, Play, Search, Download } from 'lucide-react';
import { fetchSupervisorLog, fetchTaskLog } from '../lib/api';
import { useLogStream } from '../hooks/useLogStream';
import { useTasks } from '../hooks/useTasks';
import { Input, Select } from './ui/Field';
import { IconButton } from './ui/IconButton';

export default function LogViewer() {
  const { data: tasks } = useTasks();
  const [selectedTask, setSelectedTask] = useState<string>('');
  const [supervisorLines, setSupervisorLines] = useState<string[]>([]);
  const [taskLines, setTaskLines] = useState<string[]>([]);
  const [autoScroll, setAutoScroll] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');

  const { lines: supervisorStreamLines } = useLogStream('/api/logs/stream/supervisor');
  const { lines: taskStreamLines } = useLogStream(selectedTask ? `/api/logs/stream/task/${encodeURIComponent(selectedTask)}` : null);

  // Load initial supervisor log
  useEffect(() => {
    fetchSupervisorLog(500).then(d => setSupervisorLines(d.lines)).catch(() => {});
  }, []);

  // Load task log when selection changes
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (!selectedTask) { setTaskLines([]); return; }
    fetchTaskLog(selectedTask, 500).then(d => setTaskLines(d.lines)).catch(() => {});
  }, [selectedTask]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const allSupervisorLines = useMemo(
    () => [...supervisorLines, ...supervisorStreamLines],
    [supervisorLines, supervisorStreamLines]
  );
  const allTaskLines = useMemo(
    () => [...taskLines, ...taskStreamLines],
    [taskLines, taskStreamLines]
  );

  const downloadLog = (lines: string[], filename: string) => {
    const blob = new Blob([lines.join('\n')], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename; a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-3 h-full flex flex-col">
      {/* Controls */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex-1" />
        {/* Below lg the controls wrap and the task <select> is width-capped: a
            select is as wide as its longest option, and the task names made it
            937px, which the section card clipped rather than scrolled. */}
        <div className="flex items-center gap-2 flex-wrap min-w-0 w-full lg:w-auto lg:flex-nowrap">
          <div className="relative min-w-0 max-w-full w-48">
            <Search aria-hidden="true" className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-[var(--text-tertiary)] pointer-events-none" />
            <Input
              type="text"
              aria-label="Search logs"
              placeholder="Search logs..."
              value={searchTerm}
              onChange={e => setSearchTerm(e.target.value)}
              className="pl-8"
            />
          </div>
          <div className="min-w-0 max-w-full w-full lg:w-auto">
            <Select
              aria-label="Task log"
              value={selectedTask}
              onChange={e => setSelectedTask(e.target.value)}
            >
              <option value="">Select task log...</option>
              {tasks?.map(t => <option key={t.name} value={t.name}>{t.name.replace('.md', '')}</option>)}
            </Select>
          </div>
          <button type="button" aria-pressed={autoScroll} onClick={() => setAutoScroll(!autoScroll)} className={`h-8 coarse:min-h-11 px-3 border border-line rounded-md text-body font-medium flex items-center gap-1.5 transition-colors active:scale-[0.97] ${autoScroll ? 'bg-surface-2 text-fg' : 'text-fg-2'}`}>
            {autoScroll ? <Pause aria-hidden="true" className="w-3 h-3" /> : <Play aria-hidden="true" className="w-3 h-3" />}
            {autoScroll ? 'Auto-scroll' : 'Paused'}
          </button>
        </div>
      </div>

      {/* Log Panes */}
      <div className="flex-1 grid grid-cols-1 lg:grid-cols-2 gap-3">
        <LogPane lines={allSupervisorLines} onAutoScroll={autoScroll} title="Supervisor Log" searchTerm={searchTerm} onDownload={downloadLog} />
        <LogPane lines={allTaskLines} onAutoScroll={autoScroll} title={selectedTask ? `Task: ${selectedTask.replace('.md', '')}` : 'Task Log'} searchTerm={searchTerm} onDownload={downloadLog} />
      </div>
    </div>
  );
}

function LogPane({ lines, onAutoScroll, title, searchTerm, onDownload }: { lines: string[]; onAutoScroll: boolean; title: string; searchTerm: string; onDownload: (lines: string[], filename: string) => void }) {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (onAutoScroll) {
      const el = containerRef.current;
      if (el) el.scrollTop = el.scrollHeight;
    }
  }, [lines, onAutoScroll]);

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-surface border border-line rounded-lg overflow-hidden">
      <div className="px-4 py-2.5 border-b border-line flex items-center justify-between">
        <h3 className="text-note font-semibold text-fg">{title}</h3>
        <div className="flex items-center gap-2">
          <span className="text-mini font-mono text-[var(--text-tertiary)]">{lines.length} lines</span>
          <IconButton
            icon={Download}
            label={`Download ${title}`}
            size="sm"
            onClick={() => onDownload(lines, `${title.toLowerCase().replace(/\s+/g, '-')}.txt`)}
          />
        </div>
      </div>
      <div ref={containerRef} className="log-viewer flex-1 overflow-y-auto p-3 min-h-[300px] max-h-[calc(100dvh-300px)]">
        {lines.length === 0 && <div className="text-[var(--text-tertiary)]">No log entries</div>}
        {lines.map((line, i) => {
          const filtered = searchTerm ? line.toLowerCase().includes(searchTerm.toLowerCase()) : true;
          if (!filtered) return null;
          return (
            <div key={i} className="py-0.5 text-fg-2 hover:text-fg transition-colors">
              <span className="text-[var(--text-tertiary)] mr-2 select-none inline-block w-10 text-right">{i + 1}</span>
              {searchTerm ? highlightMatch(line, searchTerm) : line}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function highlightMatch(text: string, term: string): React.ReactNode {
  if (!term) return text;
  const idx = text.toLowerCase().indexOf(term.toLowerCase());
  if (idx === -1) return text;
  return (
    <>
      {text.slice(0, idx)}
      <span className="bg-warn/30 text-warn rounded px-0.5">{text.slice(idx, idx + term.length)}</span>
      {text.slice(idx + term.length)}
    </>
  );
}
