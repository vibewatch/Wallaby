import { AppShell } from "@/components/app-shell";
import { requireUser } from "@/lib/auth-user";
import { studioContext } from "@/lib/ai/studio-view";
import { db } from "@/lib/db";
import { parseTheme } from "@/lib/theme";

export default async function EntriesLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser();
  const [profile, preference, all, unread, archive, starred, annotated, untagged, tags, tagCount, queued, studio] = await Promise.all([
    db.user.findUniqueOrThrow({ where: { id: user.id }, select: { name: true, email: true, role: true } }),
    db.userPreference.findUnique({ where: { userId: user.id }, select: { theme: true, autoArchiveListened: true, keyboardShortcuts: true } }),
    db.entry.count({ where: { userId: user.id } }),
    db.entry.count({ where: { userId: user.id, archived: false } }),
    db.entry.count({ where: { userId: user.id, archived: true } }),
    db.entry.count({ where: { userId: user.id, starred: true } }),
    db.entry.count({ where: { userId: user.id, annotations: { some: {} } } }),
    db.entry.count({ where: { userId: user.id, tags: { none: {} } } }),
    // The sidebar shows only the most used tags; the rest are on /entries/tags.
    db.tag.findMany({ where: { userId: user.id }, include: { _count: { select: { entries: true } } }, orderBy: [{ entries: { _count: "desc" } }, { label: "asc" }], take: 8 }),
    db.tag.count({ where: { userId: user.id } }),
    db.listenQueueItem.count({ where: { userId: user.id } }),
    studioContext(user.id),
  ]);
  return (
    <AppShell
      user={profile}
      theme={parseTheme(preference?.theme)}
      counts={{ all, unread, archive, starred, annotated, untagged }}
      tags={tags}
      tagCount={tagCount}
      keyboardShortcuts={preference?.keyboardShortcuts ?? true}
      listening={{ naturalAccess: studio.access.narration, autoArchiveListened: preference?.autoArchiveListened ?? false, queued }}
    >
      {children}
    </AppShell>
  );
}
