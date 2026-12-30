import { useEffect } from "react";

/**
 * On a slow line the page is there to tap before its code is. A file chosen in that moment is held by the browser, but
 * nobody was told of it: this tells the page as soon as it can hear.
 */
export function useEarlyChoice() {
  useEffect(() => {
    for (const input of document.querySelectorAll<HTMLInputElement>("input[type=file]"))
      if (input.files?.length) input.dispatchEvent(new Event("change", { bubbles: true }));
  }, []);
}
