export default function DriveLoading() {
  return <div className="loading-page" role="status" aria-label="Loading your drive" aria-busy="true">
    <div className="skeleton skeleton-title" aria-hidden="true" />
    <div className="quick-grid" aria-hidden="true"><div className="skeleton skeleton-card" /><div className="skeleton skeleton-card" /><div className="skeleton skeleton-card" /></div>
    <div className="skeleton skeleton-toolbar" aria-hidden="true" />
    <div className="skeleton skeleton-list" aria-hidden="true" />
  </div>;
}
