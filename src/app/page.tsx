import { AdminApp } from '@/components/admin-app';
import { isComplaintsEnabled } from '@/lib/server-config';

export default function Home() {
  return <AdminApp complaintsEnabled={isComplaintsEnabled()} />;
}
