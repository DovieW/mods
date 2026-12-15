export function mountWaitingTab(open: () => Promise<unknown>) {
  const button = document.querySelector<HTMLButtonElement>("#load-now");
  const status = document.querySelector("#status");

  button?.addEventListener("click", () => {
    button.disabled = true;
    void open().then(
      (opened: unknown) => {
        if (opened !== true && status) {
          status.textContent = "This queued address is no longer available.";
        }
      },
      () => {
        button.disabled = false;
        if (status)
          status.textContent = "Chrome couldn’t open the page. Try again.";
      },
    );
  });
}
