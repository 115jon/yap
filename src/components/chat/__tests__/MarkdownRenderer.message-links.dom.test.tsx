// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { buildMessageLink } from "@/lib/message-link";

import { MarkdownRenderer } from "../MarkdownRenderer";

const target = {
  serverId: "0f8fad5b-d9cb-469f-a165-70867728950e",
  channelId: "7c9e6679-7425-40de-944b-e07fc1f90ae7",
  messageId: "3d6f0a52-9c1e-4b7a-8f2d-5e4c3b2a1908",
};
const LINK = buildMessageLink(
  target.serverId,
  target.channelId,
  target.messageId,
);

const jumps = vi.fn((event: Event) => (event as CustomEvent).detail);
/** Whether the page left the last click to the browser. */
let leftToBrowser: boolean | null;
const afterPage = (event: Event) => {
  leftToBrowser = !event.defaultPrevented;
  event.preventDefault();
};

beforeEach(() => {
  leftToBrowser = null;
  window.addEventListener("navigate-channel", jumps);
  window.addEventListener("click", afterPage);
  window.addEventListener("auxclick", afterPage);
});
afterEach(() => {
  cleanup();
  window.removeEventListener("navigate-channel", jumps);
  window.removeEventListener("click", afterPage);
  window.removeEventListener("auxclick", afterPage);
  jumps.mockClear();
});

const show = (content: string, jumpLinks = true) => {
  render(<MarkdownRenderer content={content} jumpLinks={jumpLinks} />);
  return screen.getByRole("link");
};
const expectJump = () => {
  expect(jumps).toHaveBeenCalledTimes(1);
  expect(jumps).toHaveLastReturnedWith(target);
  expect(leftToBrowser).toBe(false);
};
const expectNewTab = () => {
  expect(jumps).not.toHaveBeenCalled();
  expect(leftToBrowser).toBe(true);
};

it.each([
  ["as it is", `see ${LINK}.`],
  ["with a label", `[this one](${LINK})`],
  ["in bold", `**${LINK}**`],
  ["in a quote", `> ${LINK}`],
])("a click on a message link jumps (%s)", (_, content) => {
  const link = show(content);
  expect(link.getAttribute("href")).toBe(LINK);
  expect(link.getAttribute("target")).toBe("_blank");
  expect(link.getAttribute("rel")).toBe("noopener noreferrer");
  fireEvent.click(link);
  expectJump();
});

it("Enter on a message link jumps", async () => {
  const link = show(LINK);
  link.focus();
  await userEvent.keyboard("{Enter}");
  expectJump();
});

it.each([
  ["Ctrl", { ctrlKey: true }],
  ["Cmd", { metaKey: true }],
  ["Shift", { shiftKey: true }],
  ["Alt", { altKey: true }],
])("%s and a click is the browser's", (_, keys) => {
  fireEvent.click(show(LINK), keys);
  expectNewTab();
});

it("a middle click is the browser's", () => {
  fireEvent(
    show(LINK),
    new MouseEvent("auxclick", { button: 1, bubbles: true, cancelable: true }),
  );
  expectNewTab();
});

it.each([
  ["another site", "https://example.com/chat/a/b?message=c"],
  ["another page of ours", `${window.location.origin}/invite/abc`],
])("a link to %s stays a new tab", (_, href) => {
  fireEvent.click(show(href));
  expectNewTab();
});

it("a message link stays a new tab where nobody asked for jumps", () => {
  fireEvent.click(show(LINK, false));
  expectNewTab();
});

it("the click that uncovers a spoiler does not open the link in it", () => {
  render(<MarkdownRenderer content={`||${LINK}||`} jumpLinks />);
  fireEvent.click(screen.getByText(LINK));
  expect(jumps).not.toHaveBeenCalled();
  expect(screen.queryByRole("button")).toBeNull();
  fireEvent.click(screen.getByRole("link"));
  expectJump();
});
