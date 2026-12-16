import { Room } from "@/components/Room";

export default async function RoomPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const roomId = decodeURIComponent(id).toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 32) || "lobby";
  return <Room roomId={roomId} />;
}
