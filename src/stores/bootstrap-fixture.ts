const iso = (n: number) =>
  new Date(Date.UTC(2026, 11, 1, 0, 0, n)).toISOString();

const user = (i: number) => ({
  id: `user-${i}`,
  username: `user${i}`,
  display_name: `User ${i}`,
  avatar_url: `https://cdn.test/avatars/user-${i}.webp`,
  avatar_display: null,
  banner_url: null,
  nameplate_url: null,
  profile_accent_color: "#7c3aed",
  display_name_style: "plain",
  status: "online",
  custom_status: null,
  created_at: iso(0),
  updated_at: iso(1),
  bio: "Hello there, this is a bio that is a bit long to be realistic.",
  pronouns: "they/them",
});

const channel = (id: string, serverId: string, i: number) => ({
  id,
  server_id: serverId,
  name: `channel-${i}`,
  channel_type: i % 5 === 4 ? "voice" : "text",
  category_id: `cat-${serverId}-${i % 3}`,
  position: i,
  topic: "A topic for the channel",
  created_at: iso(0),
});

const tree = (serverId: string, n: number) => ({
  channels: Array.from({ length: n }, (_, i) =>
    channel(`ch-${serverId}-${i}`, serverId, i),
  ),
  categories: Array.from({ length: 3 }, (_, i) => ({
    id: `cat-${serverId}-${i}`,
    server_id: serverId,
    name: `Category ${i}`,
    rank: String(i),
  })),
});

/** A realistic body: 5 servers (20 channels each), 30 members, 50 messages. */
export function makeBody() {
  const servers = Array.from({ length: 5 }, (_, i) => ({
    id: `server-${i + 1}`,
    name: `Server ${i + 1}`,
    owner_id: "user-1",
    icon_url: `https://cdn.test/icons/server-${i + 1}.webp`,
  }));
  const channelsByServer: Record<string, ReturnType<typeof tree>> = {};
  for (const s of servers) channelsByServer[s.id] = tree(s.id, 20);
  const messages = Array.from({ length: 50 }, (_, i) => ({
    id: `message-${String(i).padStart(3, "0")}`,
    channel_id: "ch-server-1-0",
    author_id: `user-${(i % 30) + 1}`,
    author: user((i % 30) + 1),
    content: `message number ${i} with some text in it, long enough to look like chat`,
    is_pinned: false,
    created_at: iso(i + 10),
    attachments:
      i % 7 === 0
        ? [
            {
              id: `att-${i}`,
              filename: "a.png",
              file_key: `k/${i}`,
              content_type: "image/png",
              size_bytes: 1234,
              url: `https://cdn.test/k/${i}`,
            },
          ]
        : [],
    reactions: i % 5 === 0 ? [{ emoji: "👍", count: 2, me: false }] : [],
    embeds: [],
  }));
  return {
    me: {
      ...user(1),
      theme_sync_enabled: 0,
      media_content_filter: "standard",
      sound_settings: {},
    },
    servers,
    readStates: {
      read_states: servers.flatMap((s) =>
        channelsByServer[s.id]!.channels.map((c) => ({
          channel_id: c.id,
          last_read_at: iso(5),
        })),
      ),
      last_messages: servers.flatMap((s) =>
        channelsByServer[s.id]!.channels.map((c) => ({
          channel_id: c.id,
          last_message_at: iso(60),
        })),
      ),
    },
    dms: Array.from({ length: 10 }, (_, i) => ({
      id: `dm-${i}`,
      name: "dm",
      recipient: user(i + 2),
    })),
    friends: Array.from({ length: 15 }, (_, i) => ({
      user: user(i + 2),
      type: 1,
      created_at: iso(0),
    })),
    notifySettings: { settings: [], server_time: iso(0) },
    channelsByServer,
    active: {
      serverId: "server-1",
      channelId: "ch-server-1-0",
      channels: channelsByServer["server-1"]!,
      members: Array.from({ length: 30 }, (_, i) => ({
        user: user(i + 1),
        role: i === 0 ? 2 : 0,
      })),
      messages: { messages, hasMoreBefore: true, hasMoreAfter: false },
    },
  };
}
