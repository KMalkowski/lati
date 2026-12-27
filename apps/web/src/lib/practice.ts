import { useNavigate } from "@tanstack/react-router";
import { useAction } from "./action.ts";
import { rpc } from "./rpc.ts";

/** Starts a practice session, on everything or on some ideas, and opens it. */
export function usePractice() {
  const navigate = useNavigate();
  return useAction(async (on?: { title: string; claimIds?: string[]; factIds?: string[]; topicId?: string }) => {
    const { chatId } = await rpc("chats.createPractice", on ? { ...on, title: on.title.length > 60 ? `${on.title.slice(0, 57)}…` : on.title } : {});
    void navigate({ to: "/chat/$chatId", params: { chatId } });
  });
}
