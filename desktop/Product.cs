using System.Reflection;

[assembly: AssemblyTitle(Product.Name)]
[assembly: AssemblyProduct(Product.Name)]
[assembly: AssemblyDescription("第三方教务工具 · Windows 桌面版")]
[assembly: AssemblyVersion("2.5.1.0")]
[assembly: AssemblyFileVersion("2.5.1.0")]
[assembly: AssemblyInformationalVersion("2.5.1")]
[assembly: System.Runtime.Versioning.TargetFramework(".NETFramework,Version=v4.8")]

internal static class Product
{
    internal const string Name = "浙师大综合教务助手";
}
