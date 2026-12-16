export type PageHeadingPage = "friends" | "inbox";

export interface PagePhrase {
  eyebrow: string;
  title: string;
  description: string;
}

// Add a complete phrase here to give a page another variation. Keep each set
// together so the heading and description always sound like the same thought.
export const PAGE_PHRASES: Record<PageHeadingPage, readonly PagePhrase[]> = {
  friends: [
    {
      eyebrow: "THE USUAL CREW",
      title: "Your mates.",
      description: "Pick a name and say hey. Doesn't need to be a whole thing.",
    },
    {
      eyebrow: "GOOD COMPANY",
      title: "Who's around?",
      description: "Find a familiar face and pick up where you left off.",
    },
    {
      eyebrow: "BEEN A MINUTE?",
      title: "Time for a catch-up.",
      description: "Send a message, share a clip, or ask how things are going.",
    },
    {
      eyebrow: "KEEP IN TOUCH",
      title: "Give them a shout.",
      description: "A quick hello is a pretty good place to start.",
    },
    {
      eyebrow: "NO OCCASION NEEDED",
      title: "Fancy a chat?",
      description: "Your friends and conversations, ready when you are.",
    },
    {
      eyebrow: "FAMILIAR FACES",
      title: "Round up the crew.",
      description: "Sort out a game or spend a while talking about nothing.",
    },
    {
      eyebrow: "THE PEOPLE YOU KNOW",
      title: "Same mates, new stories.",
      description: "There's always something worth sending to a friend.",
    },
    {
      eyebrow: "START WITH A HELLO",
      title: "Got a minute?",
      description: "Check who's online or leave a message for later.",
    },
  ],
  inbox: [
    {
      eyebrow: "OPEN FOR A HELLO",
      title: "Your inbox.",
      description: "Group chats and messages from people you haven't added yet.",
    },
    {
      eyebrow: "STARTING A CONVERSATION",
      title: "Fancy saying hey?",
      description: "Chats beyond your friends list have a home here too.",
    },
    {
      eyebrow: "BEFORE THE FRIEND REQUEST",
      title: "It starts with a hello.",
      description: "Messages from people outside your friends list land here.",
    },
    {
      eyebrow: "A PLACE TO CATCH UP",
      title: "Check the inbox.",
      description: "Have a look through your group chats and other conversations.",
    },
    {
      eyebrow: "NO RUSH TO REPLY",
      title: "Take your time.",
      description: "Your group messages and chats outside the friends list are here.",
    },
    {
      eyebrow: "SAY IT HERE",
      title: "A chat's a chat.",
      description: "You don't have to be on the friends list to say hello.",
    },
    {
      eyebrow: "ROOM FOR A CONVERSATION",
      title: "Drop a line.",
      description: "Pick up a group chat or a conversation with someone new.",
    },
    {
      eyebrow: "A QUICK LOOK IN",
      title: "Anything to catch up on?",
      description: "Browse messages from beyond your friends list at your own pace.",
    },
  ],
};

/** Choose evenly from the available phrases, skipping the last one shown. */
export function choosePhraseIndex(count: number, previous: number | undefined, random = Math.random): number {
  if (!Number.isInteger(count) || count < 1) throw new RangeError("At least one phrase is required.");
  const skipPrevious = previous !== undefined && Number.isInteger(previous) && previous >= 0 && previous < count;
  if (count === 1) return 0;
  const choice = Math.floor(random() * (count - Number(skipPrevious)));
  return skipPrevious && choice >= previous ? choice + 1 : choice;
}
