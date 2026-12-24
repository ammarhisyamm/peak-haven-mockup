import { useEffect, useState } from 'react';
import { FolderOpen, Loader2, Save, Trash2 } from 'lucide-react';
import { deleteProject, listProjects, type StoredProject } from '../../lib/projects';
import { Button } from '../ui/button';
import { Input } from '../ui/input';

/** Saves the current mockup in this browser and opens earlier ones. */
export default function ProjectList({
  onSave,
  onOpen,
}: {
  onSave: (name: string) => Promise<void>;
  onOpen: (p: StoredProject) => void;
}) {
  const [projects, setProjects] = useState<StoredProject[] | null>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = () =>
    listProjects()
      .then(setProjects)
      .catch(() => {
        setProjects([]);
        setError('Saved projects are unavailable in this browser.');
      });
  useEffect(() => {
    refresh();
  }, []);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await onSave(name.trim() || `Mockup ${new Date().toLocaleString()}`);
      setName('');
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save the project.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <div className="flex gap-2">
        <Input
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && save()}
          placeholder="Project name"
          aria-label="Project name"
          className="h-9 min-w-0 flex-1"
        />
        <Button onClick={save} disabled={busy} className="h-9 font-semibold">
          {busy ? <Loader2 className="animate-spin" data-icon="inline-start" /> : <Save data-icon="inline-start" />}
          Save
        </Button>
      </div>
      <p className="mt-1.5 text-[11px] text-muted-foreground">Projects are saved in this browser, artwork included.</p>
      {error && <p className="mt-2 text-xs text-destructive">{error}</p>}

      <ul className="mt-3 max-h-[50vh] space-y-2 overflow-y-auto">
        {projects === null && <li className="py-4 text-center text-sm text-muted-foreground">Loading…</li>}
        {projects?.length === 0 && <li className="py-4 text-center text-sm text-muted-foreground">No saved projects yet.</li>}
        {projects?.map((p) => (
          <li key={p.id} className="flex items-center gap-3 rounded-xl border border-border bg-card p-2">
            <img src={p.thumbnail} alt="" className="h-14 w-14 rounded-lg bg-muted object-contain" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium text-foreground">{p.name}</p>
              <p className="text-xs text-muted-foreground">
                {p.doc.presetId} · {new Date(p.updatedAt).toLocaleDateString()}
              </p>
            </div>
            <Button variant="ghost" size="icon-sm" onClick={() => onOpen(p)} aria-label={`Open ${p.name}`} title="Open">
              <FolderOpen />
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={async () => {
                await deleteProject(p.id);
                refresh();
              }}
              className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
              aria-label={`Delete ${p.name}`}
              title="Delete"
            >
              <Trash2 />
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}
