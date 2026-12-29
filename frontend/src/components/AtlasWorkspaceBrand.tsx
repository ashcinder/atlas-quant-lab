import { TrineMark } from './TrineMark'

/** Shared identity for the three Trine workspaces. */
export default function AtlasWorkspaceBrand() {
  return <a className="atlas-workspace-brand" href="#single" aria-label="Trine 策略中心">
    <span className="atlas-workspace-monogram" aria-hidden="true"><TrineMark size={20} /></span>
    <strong>Trine</strong>
  </a>
}
