/** The pixel H tile follows the theme: an ink tile on light, a paper tile on dark. */
export function Brand() {
  return (
    <div class="brand">
      <svg class="brand-icon" viewBox="0 0 1024 1024" aria-hidden="true">
        <rect class="brand-icon-tile" width="1024" height="1024" rx="224" />
        <path
          class="brand-icon-glyph"
          d="M256 288H288V256H416V448H608V256H736V288H768V736H736V768H608V576H416V768H288V736H256Z"
        />
      </svg>
      <span class="wordmark">hush</span>
    </div>
  );
}
