'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { discoveryApi, usersApi, type FollowListItem } from '@/lib/api';
import { useAuth } from '@/contexts/AuthContext';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';

type Person = {
  id: string;
  displayName: string | null;
  username?: string | null;
  avatarUrl?: string | null;
  headline?: string | null;
  role?: string | null;
};

function profileHref(person: Person) {
  return person.role === 'service_provider'
    ? `/pro-networx/u/${person.id}`
    : `/artist/${person.id}`;
}

/** Search every discoverable account, or just mutual friends. */
export function FindPeople({ intent = 'profile' }: { intent?: 'profile' | 'message' }) {
  const router = useRouter();
  const { profile } = useAuth();
  const [query, setQuery] = useState('');
  const [friendsOnly, setFriendsOnly] = useState(false);
  const [people, setPeople] = useState<Person[]>([]);
  const [friends, setFriends] = useState<FollowListItem[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!profile?.id) return;
    let cancelled = false;
    usersApi.getFriends(profile.id, { limit: 200 }).then((res) => {
      if (!cancelled) setFriends(res.data.items ?? []);
    }).catch(() => {
      if (!cancelled) setFriends([]);
    });
    return () => {
      cancelled = true;
    };
  }, [profile?.id]);

  useEffect(() => {
    const q = query.trim();
    if (friendsOnly) {
      const term = q.toLowerCase();
      setPeople(
        friends
          .filter((friend) => {
            if (!term) return true;
            return `${friend.displayName ?? ''} ${friend.username ?? ''}`
              .toLowerCase()
              .includes(term);
          })
          .map((friend) => ({
            id: friend.id,
            displayName: friend.displayName,
            username: friend.username,
            avatarUrl: friend.avatarUrl,
            headline: friend.headline,
            role: friend.role,
          })),
      );
      return;
    }
    if (q.length < 2) {
      setPeople([]);
      return;
    }
    let cancelled = false;
    setLoading(true);
    const timer = setTimeout(() => {
      discoveryApi
        .listPeople({ search: q, role: 'all', includeListeners: true, limit: 20 })
        .then((res) => {
          const items = (res.data as { items?: Person[] }).items ?? [];
          if (!cancelled) setPeople(items);
        })
        .catch(() => {
          if (!cancelled) setPeople([]);
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, friendsOnly, friends]);

  const open = (person: Person) => {
    if (intent === 'message') {
      router.push(`/messages?with=${person.id}`);
      return;
    }
    router.push(profileHref(person));
  };

  return (
    <div className="mx-auto flex w-full max-w-lg flex-col gap-4">
      <div>
        <h1 className="text-2xl font-semibold">Find people</h1>
        <p className="text-sm text-muted-foreground">
          Search by name or username. Friends are people you both follow.
        </p>
      </div>
      <Input
        autoFocus
        placeholder="Search people"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        aria-label="Search people"
      />
      <div className="flex gap-2">
        <Button
          type="button"
          size="sm"
          variant={friendsOnly ? 'default' : 'outline'}
          onClick={() => setFriendsOnly((value) => !value)}
        >
          Friends
        </Button>
        <Button type="button" size="sm" variant="outline" asChild>
          <Link href="/discover">Browse Discover</Link>
        </Button>
      </div>
      {loading && <p className="text-sm text-muted-foreground">Searching…</p>}
      {!loading && query.trim().length < 2 && !friendsOnly && (
        <p className="text-sm text-muted-foreground">Type at least two letters.</p>
      )}
      <ul className="divide-y rounded-xl border">
        {people.map((person) => (
          <li key={person.id}>
            <button
              type="button"
              onClick={() => open(person)}
              className="flex w-full items-center gap-3 px-3 py-3 text-left hover:bg-muted/50"
            >
              <span className="min-w-0">
                <span className="block truncate font-medium">
                  {person.displayName || person.username || 'Listener'}
                </span>
                {person.username && (
                  <span className="block truncate text-xs text-muted-foreground">
                    @{person.username}
                  </span>
                )}
              </span>
            </button>
          </li>
        ))}
        {!loading && (friendsOnly || query.trim().length >= 2) && people.length === 0 && (
          <li className="px-3 py-6 text-center text-sm text-muted-foreground">
            No people found.
          </li>
        )}
      </ul>
    </div>
  );
}
