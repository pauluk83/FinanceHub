// FinanceHub — Windows Hello consent helper.
//
// A desktop process cannot call UserConsentVerifier.RequestVerificationAsync
// directly: that overload expects a CoreWindow. The supported path is the
// IUserConsentVerifierInterop activation factory, which takes the app's own
// HWND so the Windows Security dialog belongs to the FinanceHub window. This
// helper exists because Electron has no Windows Hello API of its own.
//
// Usage
//   FinanceHub-Hello.exe availability
//   FinanceHub-Hello.exe "<reason>" <hwnd>
//
// Exit codes: 0 verified (or Available), 1 not verified, 2 interop HRESULT,
// 3 exception. The result name is written to stdout.
//
// Rebuild (Windows SDK + .NET Framework 4.8 are enough):
//   csc /target:exe /out:FinanceHub-Hello.exe ^
//     /r:"C:\Program Files (x86)\Windows Kits\10\UnionMetadata\10.0.26100.0\Facade\windows.winmd" ^
//     /r:"C:\Program Files (x86)\Windows Kits\10\References\10.0.26100.0\Windows.Foundation.FoundationContract\4.0.0.0\Windows.Foundation.FoundationContract.winmd" ^
//     /r:"C:\Program Files (x86)\Windows Kits\10\References\10.0.26100.0\Windows.Foundation.UniversalApiContract\19.0.0.0\Windows.Foundation.UniversalApiContract.winmd" ^
//     /r:System.Runtime.WindowsRuntime.dll /r:System.Runtime.dll Program.cs

using System;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.WindowsRuntime;
using System.Threading.Tasks;
using Windows.Foundation;
using Windows.Security.Credentials.UI;

internal static class Hello
{
    [ComImport]
    [Guid("39E050C3-4E74-441A-8DC0-B81104DF949C")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IUserConsentVerifierInterop
    {
        // IInspectable, which every WinRT runtime class interface derives from.
        void GetIids(out uint iidCount, out IntPtr iids);
        void GetRuntimeClassName(out IntPtr className);
        void GetTrustLevel(out int trustLevel);

        [PreserveSig]
        int RequestVerificationForWindowAsync(
            IntPtr appWindow,
            [MarshalAs(UnmanagedType.HString)] string message,
            ref Guid riid,
            [MarshalAs(UnmanagedType.Interface)] out object asyncOperation);
    }

    private static int Main(string[] args)
    {
        try
        {
            return Run(args).GetAwaiter().GetResult();
        }
        catch (Exception error)
        {
            Console.Error.WriteLine(error.GetType().Name + ": " + error.Message);
            return 3;
        }
    }

    private static async Task<int> Run(string[] args)
    {
        if (args.Length > 0 && args[0] == "availability")
        {
            var availability = await UserConsentVerifier.CheckAvailabilityAsync();
            Console.WriteLine(availability);
            // UserConsentVerifierAvailability.Available; compared by name so the
            // helper does not need the availability enum type imported.
            return availability.ToString() == "Available" ? 0 : 1;
        }

        var message = args.Length > 0 && args[0].Length > 0 ? args[0] : "Verify it's you";
        var hwnd = args.Length > 1 ? new IntPtr(long.Parse(args[1])) : IntPtr.Zero;
        var factory = (IUserConsentVerifierInterop)WindowsRuntimeMarshal.GetActivationFactory(typeof(UserConsentVerifier));
        var riid = typeof(IAsyncOperation<UserConsentVerificationResult>).GUID;
        object operation;
        var hr = factory.RequestVerificationForWindowAsync(hwnd, message, ref riid, out operation);
        if (hr != 0)
        {
            Console.Error.WriteLine("hr=0x" + hr.ToString("X8"));
            return 2;
        }

        var result = await (IAsyncOperation<UserConsentVerificationResult>)operation;
        Console.WriteLine(result);
        return result == UserConsentVerificationResult.Verified ? 0 : 1;
    }
}
