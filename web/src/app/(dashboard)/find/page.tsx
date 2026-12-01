'use client';

import { useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import { FindPeople } from '@/components/people/FindPeople';

function FindPageInner() {
  const params = useSearchParams();
  const intent = params.get('intent') === 'message' ? 'message' : 'profile';
  return <FindPeople intent={intent} />;
}

export default function FindPage() {
  return (
    <Suspense>
      <FindPageInner />
    </Suspense>
  );
}
