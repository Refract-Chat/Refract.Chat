import { getDeviceLabel } from "../../hooks/useMediaDevices";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";

const CONTENT_CLASS = "bg-popover/95 border-foreground/15 text-foreground ";
const ITEM_CLASS = "focus:bg-foreground/20 focus:text-foreground data-[state=checked]:text-foreground";
const DISABLED_ITEM_CLASS = "text-foreground/60 focus:bg-foreground/10 focus:text-foreground";

interface MediaDeviceSelectProps {
  devices: MediaDeviceInfo[];
  loading: boolean;
  value: string;
  onValueChange: (deviceId: string) => void;
  placeholder: string;
  emptyLabel: string;
  deviceLabel: string;
  includeSystemDefault?: boolean;
}

/** The same loading, empty and labelled-device choices for audio and camera settings. */
export function MediaDeviceSelect({
  devices,
  loading,
  value,
  onValueChange,
  placeholder,
  emptyLabel,
  deviceLabel,
  includeSystemDefault = false,
}: MediaDeviceSelectProps) {
  return (
    <Select disabled={loading || devices.length === 0} value={value} onValueChange={onValueChange}>
      <SelectTrigger className="w-full bg-foreground/5 border-foreground/10 text-foreground h-10">
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent className={CONTENT_CLASS}>
        {loading ? (
          <SelectItem value="__none" disabled className={DISABLED_ITEM_CLASS}>
            Loading devices...
          </SelectItem>
        ) : devices.length > 0 ? (
          <>
            {includeSystemDefault && (
              <SelectItem value="__none" className={ITEM_CLASS}>
                System default
              </SelectItem>
            )}
            {devices.map((device, index) => (
              <SelectItem key={device.deviceId} value={device.deviceId} className={ITEM_CLASS}>
                {getDeviceLabel(device, index, deviceLabel)}
              </SelectItem>
            ))}
          </>
        ) : (
          <SelectItem value="__none" disabled className={DISABLED_ITEM_CLASS}>
            {emptyLabel}
          </SelectItem>
        )}
      </SelectContent>
    </Select>
  );
}
