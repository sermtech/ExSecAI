import { useState } from 'react';
import { HomeSection } from './HomeSection';
import { ASIDE_LINK, EXTERNAL_LINK, HOME_LIST, HOME_ROW_LINK_TOP } from './home-ui';
import { AccountNotes, EmptyRow, GoogleAside, MoreLine, PanelBody } from './TodayBits';
import { mailWhen, senderName, sliceRows, unreadTotal } from './today-model';
import { Button } from '../ui/Button';
import type { HomeGoogle, HomeSnapshot } from '../../lib/types/home';

const GMAIL_URL = 'https://mail.google.com/';

/**
 * Unread mail in INBOX, newest first, every account (D10: the mock's "from
 * people you answer" filter is deferred, so the heading says "Unread"). The
 * account chips filter the list; each count is the server's unread count for
 * that account, "50+" when the read hit its cap. Each row opens its Gmail
 * thread under the right account (`HomeMail.url`). Read-only (D6).
 */
export function MailPanel({ snap, failed, rows, now }: {
  snap: HomeSnapshot | undefined;
  failed: boolean;
  rows: number;
  now: Date;
}) {
  return (
    <HomeSection title="Inbox" aside={snap && <GoogleAside what="Unread" google={snap.google} now={now} />}>
      <PanelBody snap={snap} failed={failed} rows={Math.min(rows, 3)}>
        {(s) => <Mail google={s.google} rows={rows} now={now} />}
      </PanelBody>
    </HomeSection>
  );
}

const countText = (n: number, capped: boolean) => `${n}${capped ? '+' : ''}`;

function Mail({ google, rows, now }: { google: HomeGoogle; rows: number; now: Date }) {
  const [account, setAccount] = useState<string | null>(null);
  const label = (email: string) => google.accounts.find((a) => a.email === email)?.label ?? email;
  const mail = account ? google.mail.filter((m) => m.account === account) : google.mail;
  const { shown } = sliceRows(mail, rows);
  const total = unreadTotal(account ? google.unread.filter((u) => u.email === account) : google.unread);
  const others = Math.max(0, total.count - shown.length);
  const all = unreadTotal(google.unread);

  return (
    <>
      {google.unread.length > 1 && (
        <div className="flex flex-wrap gap-2 px-1 lg:px-2.5 mb-1.5" role="group" aria-label="Show mail from">
          <Button size="sm" variant="ghost" pressed={account === null} onClick={() => setAccount(null)}>
            All <span className="font-mono tabular-nums text-fg-muted">{countText(all.count, all.capped)}</span>
          </Button>
          {google.unread.map((u) => (
            <Button key={u.email} size="sm" variant="ghost" pressed={account === u.email} onClick={() => setAccount(u.email)}>
              {label(u.email)} <span className="font-mono tabular-nums text-fg-muted">{countText(u.count, u.capped)}</span>
            </Button>
          ))}
        </div>
      )}
      <AccountNotes accounts={google.accounts} now={now} />
      {shown.length === 0
        ? <EmptyRow>No unread mail.</EmptyRow>
        : (
          <div className={HOME_LIST}>
            {shown.map((m) => (
              <a key={`${m.account}:${m.id}`} href={m.url} {...EXTERNAL_LINK} className={HOME_ROW_LINK_TOP}>
                <span className="flex-1 min-w-0 flex flex-col gap-0.5">
                  <span className="truncate text-body" title={`${m.from} - ${m.subject}`}>
                    <span className="font-medium text-fg">{senderName(m.from)}</span>{' '}
                    <span className="text-fg-muted">&middot; {m.subject || '(No subject)'}</span>
                  </span>
                  {m.snippet && <span className="truncate text-cap text-fg-muted">{m.snippet}</span>}
                </span>
                <span className="shrink-0 pt-px text-cap text-fg-muted">
                  <span className="font-mono tabular-nums">{mailWhen(m.date, now)}</span> &middot; {label(m.account)}
                </span>
              </a>
            ))}
          </div>
        )}
      <MoreLine>
        {others > 0 && <><span className="font-mono tabular-nums">{countText(others, total.capped)}</span> other unread &middot; </>}
        <a href={GMAIL_URL} {...EXTERNAL_LINK} className={ASIDE_LINK}>Open Gmail</a>
      </MoreLine>
    </>
  );
}
