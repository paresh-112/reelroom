import { Room } from "@/components/Room";

function cleanRoomId(raw: string) {
  let id = raw;
  try {
    id = decodeURIComponent(raw);
  } catch {
    // Broken %-encoding in a hand-typed link: just use the raw text.
  }
  return id.toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 32) || "lobby";
}

export default async function RoomPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <Room roomId={cleanRoomId(id)} />;
}
