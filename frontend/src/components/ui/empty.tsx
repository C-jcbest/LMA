import { cn } from "cn"

function Empty({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="empty"
      className={cn(
        "flex min-w-0 flex-wrap items-center justify-center gap-2 px-3 py-6 text-center text-sm text-muted-foreground",
        className
      )}
      {...props}
    />
  )
}

export { Empty }
