'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { adminApi } from '@/lib/api';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';

type OnlineUser = {
  id: string;
  displayName: string | null;
  username: string | null;
  role: string | null;
  screen: string;
  platform: string;
};

type OnlineSnapshot = {
  online: number;
  places: Array<{ screen: string; count: number }>;
  users: OnlineUser[];
};

const ACCOUNT_TYPES = [
  { id: 'all', label: 'All' },
  { id: 'listener', label: 'Listener' },
  { id: 'artist', label: 'Artist' },
  { id: 'admin', label: 'Admin' },
  { id: 'dj', label: 'DJ' },
  { id: 'musician', label: 'Musician' },
  { id: 'service_provider', label: 'Service provider' },
] as const;

function accountTypeLabel(role: string | null): string {
  const match = ACCOUNT_TYPES.find((item) => item.id === role);
  if (match) return match.label;
  if (!role) return 'Account';
  return role.charAt(0).toUpperCase() + role.slice(1);
}

function platformLabel(platform: string): string {
  if (platform === 'ios') return 'iPhone';
  if (platform === 'android') return 'Android';
  if (platform === 'web') return 'Web';
  return 'App';
}

export default function AdminOnlinePage() {
  const [online, setOnline] = useState<OnlineSnapshot | null>(null);
  const [query, setQuery] = useState('');
  const [role, setRole] = useState<(typeof ACCOUNT_TYPES)[number]['id']>('all');

  useEffect(() => {
    let stopped = false;
    const load = () => {
      adminApi
        .getOnline()
        .then((res) => {
          if (!stopped) setOnline(res.data);
        })
        .catch(() => {
          if (!stopped) {
            setOnline((current) => current ?? { online: 0, places: [], users: [] });
          }
        });
    };
    load();
    const id = window.setInterval(load, 15000);
    return () => {
      stopped = true;
      window.clearInterval(id);
    };
  }, []);

  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return (online?.users ?? []).filter((person) => {
      if (role !== 'all' && (person.role ?? '') !== role) return false;
      if (!needle) return true;
      const haystack = [person.displayName, person.username, person.screen, person.role]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return haystack.includes(needle);
    });
  }, [online, query, role]);

  const count = online?.online ?? 0;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-foreground">Online now</h1>
        <p className="text-sm text-muted-foreground mt-1">
          {count === 1
            ? '1 person in the app in the last minute and a half'
            : `${count.toLocaleString()} people in the app in the last minute and a half`}
        </p>
      </div>

      {online && online.places.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {online.places.map((place) => (
            <Badge key={place.screen} variant="secondary">
              {place.screen} · {place.count}
            </Badge>
          ))}
        </div>
      )}

      <div className="flex flex-col gap-3">
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search name or username"
          className="w-full max-w-md rounded-lg border border-input bg-background px-3 py-2 text-sm text-foreground"
        />
        <div className="flex flex-wrap gap-2">
          {ACCOUNT_TYPES.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setRole(item.id)}
              className={`rounded-full px-3 py-1.5 text-sm font-medium ${
                role === item.id
                  ? 'bg-primary text-primary-foreground'
                  : 'bg-muted text-foreground'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      <p className="text-sm text-muted-foreground">
        {shown.length === 0 ? 'No one matches that filter.' : `${shown.length} showing`}
      </p>

      <div className="space-y-3">
        {shown.map((person) => {
          const name = person.displayName || person.username || 'Someone';
          return (
            <Card key={person.id}>
              <CardContent className="flex flex-col gap-3 py-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <p className="font-medium text-foreground truncate">{name}</p>
                  <p className="text-sm text-muted-foreground">
                    {accountTypeLabel(person.role)} · {person.screen} · {platformLabel(person.platform)}
                    {person.username ? ` · @${person.username}` : ''}
                  </p>
                </div>
                <div className="flex gap-2">
                  <Button variant="secondary" size="sm" asChild>
                    <Link href={`/admin/users/${person.id}`}>Profile</Link>
                  </Button>
                  <Button size="sm" asChild>
                    <Link href={`/messages?with=${encodeURIComponent(person.id)}`}>Message</Link>
                  </Button>
                </div>
              </CardContent>
            </Card>
          );
        })}
      </div>
    </div>
  );
}
