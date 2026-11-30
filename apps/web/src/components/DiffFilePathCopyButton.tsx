import { formatFilePathForClipboard } from "@t3tools/client-runtime/media-actions";
import { useGT } from "gt-react";
import { CopyValueButton } from "./CopyValueButton";

export function DiffFilePathCopyButton({
  filePath,
  workspaceRoot,
}: {
  filePath: string;
  workspaceRoot: string | undefined;
}) {
  const gt = useGT();
  return (
    <CopyValueButton
      value={formatFilePathForClipboard(filePath, workspaceRoot)}
      label={gt("Copy file path")}
      tooltip={gt("Copy path")}
    />
  );
}
