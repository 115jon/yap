// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import { buildMessageLink, parseMessageLink } from "../message-link";

const SERVER = "0f8fad5b-d9cb-469f-a165-70867728950e";
const CHANNEL = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
const MESSAGE = "3d6f0a52-9c1e-4b7a-8f2d-5e4c3b2a1908";
const here = window.location.origin;
const link = buildMessageLink(SERVER, CHANNEL, MESSAGE);

describe("a link to a message", () => {
  it.each([
    ["a server", SERVER],
    ["a direct message", null],
  ])("comes back as it was built (%s)", (_, serverId) => {
    expect(
      parseMessageLink(buildMessageLink(serverId, CHANNEL, MESSAGE)),
    ).toEqual({ serverId, channelId: CHANNEL, messageId: MESSAGE });
  });

  it.each([
    ["another host", link.replace(here, "https://example.com")],
    ["our host as a prefix", link.replace(here, `${here}.example.com`)],
    ["our host as a user name", link.replace(here, `${here}@example.com`)],
    ["a user name before our host", link.replace("://", "://me@")],
    ["another port", link.replace(here, "http://localhost:1")],
    ["another scheme", link.replace("http:", "https:")],
    ["no scheme", link.slice(here.length)],
    ["script", "javascript:alert(1)"],
    ["nothing", ""],
    ["no message", link.split("?")[0]!],
    ["an empty message", link.replace(MESSAGE, "")],
    ["no channel", `${here}/chat/${SERVER}?message=${MESSAGE}`],
    ["another page", link.replace("/chat/", "/share/")],
    ["a page below", link.replace("?", "/pins?")],
    ["a slash at the end", link.replace("?", "/?")],
    ["a second parameter", `${link}&from=me`],
    ["a second message", `${link}&message=${SERVER}`],
    ["a fragment", `${link}#top`],
    ["a server that is no id", link.replace(SERVER, "home")],
    ["a channel that is no id", link.replace(CHANNEL, "general")],
    ["a message that is no id", link.replace(MESSAGE, "1")],
    ["@me typed by hand", link.replace(SERVER, "@me")],
    ["a way around", link.replace("/chat/", "/x/../chat/")],
  ])("is not one with %s", (_, href) => {
    expect(href).not.toBe(link);
    expect(parseMessageLink(href)).toBeNull();
  });
});
