# Keeps the computer from going to sleep while Director can be reached from a phone. The screen may still turn off.
# Ends together with Director.
param([int]$Parent)
Add-Type -Namespace Director -Name Power -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint flags);'
while (Get-Process -Id $Parent -ErrorAction SilentlyContinue) {
  [void][Director.Power]::SetThreadExecutionState([uint32]2147483649) # until told otherwise, the system is needed
  Start-Sleep -Seconds 20
}
