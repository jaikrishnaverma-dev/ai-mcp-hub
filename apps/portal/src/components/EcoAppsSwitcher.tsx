import { useEffect, useState } from 'react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './ui/dropdown-menu.js';
import { LayoutGrid, ExternalLink } from 'lucide-react';

interface EcoLauncherApp {
  app_key: string;
  display_name: string;
  description: string;
  logo_url: string | null;
  app_url: string;
  icon_key: string;
}

const FALLBACK_APPS: EcoLauncherApp[] = [
  {
    app_key: 'spent',
    display_name: 'Spent App',
    description: 'Expenses, wallets & bill splitting',
    logo_url: 'https://apptiva.in/transparent_logo.png',
    app_url: 'https://apptiva.in',
    icon_key: 'wallet',
  },
  {
    app_key: 'duo',
    display_name: 'Duo',
    description: 'Private two-person chat app',
    logo_url: null,
    app_url: 'https://duo.apptiva.in',
    icon_key: 'chat',
  },
  {
    app_key: 'mcp-hub',
    display_name: 'MCP Hub',
    description: 'Daily brief, tasks & AI MCP tools',
    logo_url: null,
    app_url: 'https://mcphub.apptiva.in/brief',
    icon_key: 'hub',
  },
];

function badgeClass(iconKey: string): string {
  if (iconKey === 'wallet') return 'bg-blue-600 text-white';
  if (iconKey === 'chat') return 'bg-violet-600 text-white';
  if (iconKey === 'hub') return 'bg-teal-600 text-white';
  return 'bg-zinc-700 text-white';
}

export function EcoAppsSwitcher({ currentAppKey = 'mcp-hub' }: { currentAppKey?: string }) {
  const [open, setOpen] = useState(false);
  const [apps, setApps] = useState<EcoLauncherApp[]>(FALLBACK_APPS);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    if (!open || loaded) return;
    let active = true;
    fetch('/api/eco/apps')
      .then((res) => res.json())
      .then((data: { success?: boolean; apps?: EcoLauncherApp[] }) => {
        if (active && data?.success && Array.isArray(data.apps) && data.apps.length > 0) {
          setApps(data.apps);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoaded(true);
      });
    return () => {
      active = false;
    };
  }, [open, loaded]);

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className="flex h-8 w-8 items-center justify-center rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-zinc-800 transition-colors"
          title="Apptiva Apps"
          aria-label="Apptiva Apps"
        >
          <LayoutGrid className="h-4 w-4" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72 rounded-2xl p-3">
        <DropdownMenuLabel className="flex items-center justify-between px-1 py-1">
          <span className="text-xs font-semibold">Apptiva Apps</span>
          <span className="rounded-full border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 px-2 py-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-300">
            Single Login
          </span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator className="my-2" />
        <div className="grid grid-cols-3 gap-1.5">
          {apps.map((app) => {
            const isCurrent = app.app_key === currentAppKey;
            const inner = (
              <>
                {!isCurrent && (
                  <ExternalLink className="absolute right-1.5 top-1.5 h-2.5 w-2.5 text-zinc-400" />
                )}
                {app.logo_url ? (
                  <img
                    src={app.logo_url}
                    alt={app.display_name}
                    className="h-9 w-9 rounded-xl bg-white p-1 object-contain border border-zinc-200/70"
                  />
                ) : (
                  <span
                    className={`flex h-9 w-9 items-center justify-center rounded-xl text-sm font-bold ${badgeClass(app.icon_key)}`}
                  >
                    {app.display_name.slice(0, 1).toUpperCase()}
                  </span>
                )}
                <span className="mt-1.5 w-full truncate text-center text-[11px] font-medium">
                  {app.display_name}
                </span>
              </>
            );

            if (isCurrent) {
              return (
                <div
                  key={app.app_key}
                  onClick={() => setOpen(false)}
                  className="relative flex flex-col items-center rounded-xl border border-zinc-900/20 dark:border-zinc-100/30 bg-zinc-100 dark:bg-zinc-800 p-2"
                >
                  {inner}
                </div>
              );
            }

            return (
              <a
                key={app.app_key}
                href={app.app_url}
                onClick={() => setOpen(false)}
                className="relative flex flex-col items-center rounded-xl border border-transparent p-2 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
              >
                {inner}
              </a>
            );
          })}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
