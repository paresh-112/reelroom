import Link from "next/link";
import { Room } from "@/components/Room";

/** Room ids look like `<slug>-<16 chars of the host's key fingerprint>`; anything else is not a valid link. */
const VALID = /^[a-z0-9-]{1,30}-[a-z2-7]{16}$/;

function cleanRoomId(raw: string) {
  let id = raw;
  try {
    id = decodeURIComponent(raw);
  } catch {
    // Broken %-encoding in a hand-typed link: just use the raw text.
  }
  return id.toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 48);
}

export default async function RoomPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const roomId = cleanRoomId(id);
  if (!VALID.test(roomId))
    return (
      <main className="center">
        <div className="card" role="alert">
          <h1>This link isn&apos;t valid</h1>
          <p className="lead">The room link looks incomplete or mistyped. Ask the host to send it again, or start a room of your own.</p>
          <Link className="primary big" href="/">
            Start a room
          </Link>
        </div>
      </main>
    );
  return <Room roomId={roomId} />;
}
