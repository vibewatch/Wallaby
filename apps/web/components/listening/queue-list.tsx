"use client";

import { ArrowDown, ArrowUp, GripVertical, Headphones, ListPlus, Play, Trash2 } from "lucide-react";
import Link from "@/components/link";
import { useCallback, useEffect, useRef, useState } from "react";

import { ConfirmForm } from "@/components/confirm-form";
import { useListening, type QueueItemJson } from "@/components/listening/listening-provider";
import { useToast } from "@/components/toast";

function itemTitle(item: QueueItemJson): string {
  return item.entry?.title ?? item.artifact?.title ?? "Audio overview";
}

/** The listen queue: play it, reorder it (drag, or the arrows), remove items, or clear it. */
export function QueueList({ initialItems }: { initialItems: QueueItemJson[] }) {
  const listening = useListening();
  const toast = useToast();
  const [items, setItems] = useState(initialItems);
  const [dragging, setDragging] = useState<string | null>(null);
  const firstVersion = useRef(listening.queueVersion);

  const reload = useCallback(async () => {
    const response = await fetch("/api/listen-queue");
    if (response.ok) setItems(((await response.json()) as { items: QueueItemJson[] }).items);
  }, []);

  // The player removes what it finishes; follow along.
  useEffect(() => {
    if (listening.queueVersion === firstVersion.current) return;
    void reload();
  }, [listening.queueVersion, reload]);

  async function move(id: string, index: number) {
    const response = await fetch(`/api/listen-queue/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ index }) });
    if (response.ok) setItems(((await response.json()) as { items: QueueItemJson[] }).items);
  }

  async function remove(id: string) {
    const response = await fetch(`/api/listen-queue/${id}`, { method: "DELETE" });
    if (response.ok || response.status === 404) setItems((current) => current.filter((item) => item.id !== id));
  }

  async function clear() {
    if ((await fetch("/api/listen-queue", { method: "DELETE" })).ok) setItems([]);
  }

  async function addUnread() {
    const response = await fetch("/api/listen-queue/bulk", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ view: "unread", limit: 20 }) });
    if (!response.ok) return;
    const result = await response.json() as { added: number; items: QueueItemJson[] };
    setItems(result.items);
    toast({ message: result.added ? `Added ${result.added} unread ${result.added === 1 ? "article" : "articles"}.` : "Every unread article is queued already.", tone: "success" });
  }

  return (
    <>
      <div className="queue-actions">
        <button type="button" className="primary-button" onClick={() => void listening.playQueue()} disabled={!items.length}><Play size={15} /> Start</button>
        <button type="button" className="secondary-button" onClick={() => void addUnread()}><ListPlus size={15} /> Add unread articles</button>
        <ConfirmForm action={clear} confirm="Remove everything from your listen queue? The articles stay in your library." confirmLabel="Confirm clear">
          <button className="text-danger" disabled={!items.length}><Trash2 size={14} /> Clear</button>
        </ConfirmForm>
      </div>
      {items.length ? (
        <ol className="queue-list" aria-label="Listen queue">
          {items.map((item, index) => {
            const title = itemTitle(item);
            const playingNow = listening.track && ((item.entry && listening.track.id === item.entry.id) || (item.artifact && listening.track.id === item.artifact.id));
            return (
              <li
                key={item.id}
                draggable
                className={`${dragging === item.id ? "dragging" : ""}${playingNow ? " playing" : ""}`}
                onDragStart={(event) => { setDragging(item.id); event.dataTransfer.effectAllowed = "move"; }}
                onDragEnd={() => setDragging(null)}
                onDragOver={(event) => { if (dragging) event.preventDefault(); }}
                onDrop={(event) => { event.preventDefault(); if (dragging && dragging !== item.id) void move(dragging, index); setDragging(null); }}
              >
                <GripVertical size={15} className="queue-grip" aria-hidden="true" />
                <div className="queue-item-body">
                  {item.entry ? <Link href={`/entries/${item.entry.id}`}>{title}</Link> : <strong>{title}</strong>}
                  <small>
                    {item.entry ? `${item.entry.domain ?? "Saved article"} · ${Math.max(1, item.entry.readingTime)} min read` : "Audio overview"}
                    {item.entry?.language && !item.entry.language.toLowerCase().startsWith("en") ? " · Not in English: read with your browser's voice" : ""}
                    {item.artifact && item.artifact.status !== "ready" ? " · Being made" : ""}
                  </small>
                </div>
                <div className="queue-item-actions">
                  {playingNow ? <span className="queue-now"><Headphones size={14} /> Playing</span> : null}
                  <button type="button" onClick={() => void listening.playQueue(item.id)} aria-label={`Play ${title}`}><Play size={15} /></button>
                  <button type="button" onClick={() => void move(item.id, index - 1)} disabled={index === 0} aria-label={`Move ${title} up`}><ArrowUp size={15} /></button>
                  <button type="button" onClick={() => void move(item.id, index + 1)} disabled={index === items.length - 1} aria-label={`Move ${title} down`}><ArrowDown size={15} /></button>
                  <button type="button" onClick={() => void remove(item.id)} aria-label={`Remove ${title}`}><Trash2 size={15} /></button>
                </div>
              </li>
            );
          })}
        </ol>
      ) : (
        <div className="empty-state">
          <span className="empty-mark"><Headphones size={36} strokeWidth={1.2} /></span>
          <h2>Nothing queued yet.</h2>
          <p>Add articles with “Add to queue” in the library or the reader, and they play one after another.</p>
        </div>
      )}
    </>
  );
}
