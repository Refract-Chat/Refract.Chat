import { useEffect, useState } from "react";
import { api, IUserSimple, parseUserAddress, toApiErrorResponse } from "@refract-chat/sdk";

/** Debounced directory search; superseded requests never replace newer results. */
export function useUserSearch(value: string, enabled = true) {
  const query = value.trim().replace(/^@/, "");
  const [state, setState] = useState<{ query: string; users: IUserSimple[]; loading: boolean; error: string | null }>({
    query: "",
    users: [],
    loading: false,
    error: null,
  });
  // someone elsewhere is looked up on their own instance, so wait for a whole
  // address rather than asking about every partial domain as it is typed
  const address = parseUserAddress(query);
  const partialAddress = query.includes("@") && !(address && /[.:]/.test(address.instance));
  const searchable = enabled && !partialAddress && (query.length >= 2 || /^\d+$/.test(query));
  useEffect(() => {
    if (!searchable) return;
    let active = true;
    setState({ query, users: [], loading: true, error: null });
    const timeout = window.setTimeout(() => {
      api.user.searchUsers(query).then(
        ({ users }) => {
          if (active) setState({ query, users, loading: false, error: null });
        },
        (error) => {
          if (active) setState({ query, users: [], loading: false, error: toApiErrorResponse(error).message! });
        },
      );
    }, 250);
    return () => {
      active = false;
      window.clearTimeout(timeout);
    };
  }, [query, searchable]);
  return !searchable || state.query !== query
    ? { users: [] as IUserSimple[], loading: searchable, error: null, searchable }
    : { ...state, searchable };
}
