using System.Globalization;
using System.Text;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Shapes;

namespace MemoryPassport.App;

/// <summary>
/// Brand marks to identify each agent. SVG paths from Simple Icons (CC0 data; marks belong to their owners).
/// Grok is not in Simple Icons, so its ring-and-slash mark is drawn from geometry.
/// </summary>
public static class Logos
{
    private static readonly Dictionary<string, string> Svg = new()
    {
        ["claude"] = "m4.7144 15.9555 4.7174-2.6471.079-.2307-.079-.1275h-.2307l-.7893-.0486-2.6956-.0729-2.3375-.0971-2.2646-.1214-.5707-.1215-.5343-.7042.0546-.3522.4797-.3218.686.0608 1.5179.1032 2.2767.1578 1.6514.0972 2.4468.255h.3886l.0546-.1579-.1336-.0971-.1032-.0972L6.973 9.8356l-2.55-1.6879-1.3356-.9714-.7225-.4918-.3643-.4614-.1578-1.0078.6557-.7225.8803.0607.2246.0607.8925.686 1.9064 1.4754 2.4893 1.8336.3643.3035.1457-.1032.0182-.0728-.164-.2733-1.3539-2.4467-1.445-2.4893-.6435-1.032-.17-.6194c-.0607-.255-.1032-.4674-.1032-.7285L6.287.1335 6.6997 0l.9957.1336.419.3642.6192 1.4147 1.0018 2.2282 1.5543 3.0296.4553.8985.2429.8318.091.255h.1579v-.1457l.1275-1.706.2368-2.0947.2307-2.6957.0789-.7589.3764-.9107.7468-.4918.5828.2793.4797.686-.0668.4433-.2853 1.8517-.5586 2.9021-.3643 1.9429h.2125l.2429-.2429.9835-1.3053 1.6514-2.0643.7286-.8196.85-.9046.5464-.4311h1.0321l.759 1.1293-.34 1.1657-1.0625 1.3478-.8804 1.1414-1.2628 1.7-.7893 1.36.0729.1093.1882-.0183 2.8535-.607 1.5421-.2794 1.8396-.3157.8318.3886.091.3946-.3278.8075-1.967.4857-2.3072.4614-3.4364.8136-.0425.0304.0486.0607 1.5482.1457.6618.0364h1.621l3.0175.2247.7892.522.4736.6376-.079.4857-1.2142.6193-1.6393-.3886-3.825-.9107-1.3113-.3279h-.1822v.1093l1.0929 1.0686 2.0035 1.8092 2.5075 2.3314.1275.5768-.3218.4554-.34-.0486-2.2039-1.6575-.85-.7468-1.9246-1.621h-.1275v.17l.4432.6496 2.3436 3.5214.1214 1.0807-.17.3521-.6071.2125-.6679-.1214-1.3721-1.9246L14.38 17.959l-1.1414-1.9428-.1397.079-.674 7.2552-.3156.3703-.7286.2793-.6071-.4614-.3218-.7468.3218-1.4753.3886-1.9246.3157-1.53.2853-1.9004.17-.6314-.0121-.0425-.1397.0182-1.4328 1.9672-2.1796 2.9446-1.7243 1.8456-.4128.164-.7164-.3704.0667-.6618.4008-.5889 2.386-3.0357 1.4389-1.882.929-1.0868-.0062-.1579h-.0546l-6.3385 4.1164-1.1293.1457-.4857-.4554.0608-.7467.2307-.2429 1.9064-1.3114Z",
        ["gemini"] = "M11.04 19.32Q12 21.51 12 24q0-2.49.93-4.68.96-2.19 2.58-3.81t3.81-2.55Q21.51 12 24 12q-2.49 0-4.68-.93a12.3 12.3 0 0 1-3.81-2.58 12.3 12.3 0 0 1-2.58-3.81Q12 2.49 12 0q0 2.49-.96 4.68-.93 2.19-2.55 3.81a12.3 12.3 0 0 1-3.81 2.58Q2.49 12 0 12q2.49 0 4.68.96 2.19.93 3.81 2.55t2.55 3.81",
        ["meta"] = "M6.915 4.03c-1.968 0-3.683 1.28-4.871 3.113C.704 9.208 0 11.883 0 14.449c0 .706.07 1.369.21 1.973a6.624 6.624 0 0 0 .265.86 5.297 5.297 0 0 0 .371.761c.696 1.159 1.818 1.927 3.593 1.927 1.497 0 2.633-.671 3.965-2.444.76-1.012 1.144-1.626 2.663-4.32l.756-1.339.186-.325c.061.1.121.196.183.3l2.152 3.595c.724 1.21 1.665 2.556 2.47 3.314 1.046.987 1.992 1.22 3.06 1.22 1.075 0 1.876-.355 2.455-.843a3.743 3.743 0 0 0 .81-.973c.542-.939.861-2.127.861-3.745 0-2.72-.681-5.357-2.084-7.45-1.282-1.912-2.957-2.93-4.716-2.93-1.047 0-2.088.467-3.053 1.308-.652.57-1.257 1.29-1.82 2.05-.69-.875-1.335-1.547-1.958-2.056-1.182-.966-2.315-1.303-3.454-1.303zm10.16 2.053c1.147 0 2.188.758 2.992 1.999 1.132 1.748 1.647 4.195 1.647 6.4 0 1.548-.368 2.9-1.839 2.9-.58 0-1.027-.23-1.664-1.004-.496-.601-1.343-1.878-2.832-4.358l-.617-1.028a44.908 44.908 0 0 0-1.255-1.98c.07-.109.141-.224.211-.327 1.12-1.667 2.118-2.602 3.358-2.602zm-10.201.553c1.265 0 2.058.791 2.675 1.446.307.327.737.871 1.234 1.579l-1.02 1.566c-.757 1.163-1.882 3.017-2.837 4.338-1.191 1.649-1.81 1.817-2.486 1.817-.524 0-1.038-.237-1.383-.794-.263-.426-.464-1.13-.464-2.046 0-2.221.63-4.535 1.66-6.088.454-.687.964-1.226 1.533-1.533a2.264 2.264 0 0 1 1.088-.285z",
    };

    private static readonly Dictionary<string, Geometry> Cache = new();

    public static Geometry Get(string key)
    {
        if (Cache.TryGetValue(key, out var g)) return g;
        try
        {
            if (key == "grok") g = Grok();
            else if (Svg.TryGetValue(key, out var d)) g = Geometry.Parse("F1 " + Normalize(d));
            else g = new EllipseGeometry(new Point(12, 12), 10, 10);
        }
        catch (FormatException) { g = new EllipseGeometry(new Point(12, 12), 10, 10); }
        g.Freeze();
        Cache[key] = g;
        return g;
    }

    public static Brush BrushFor(string key, string hex)
    {
        if (key == "gemini")
        {
            var lg = new LinearGradientBrush { StartPoint = new Point(0, 1), EndPoint = new Point(1, 0) };
            lg.GradientStops.Add(new GradientStop((Color)ColorConverter.ConvertFromString("#1C7DFF"), 0));
            lg.GradientStops.Add(new GradientStop((Color)ColorConverter.ConvertFromString("#9B72CB"), 0.55));
            lg.GradientStops.Add(new GradientStop((Color)ColorConverter.ConvertFromString("#D96570"), 1));
            lg.Freeze();
            return lg;
        }
        var b = new SolidColorBrush((Color)ColorConverter.ConvertFromString(hex));
        b.Freeze();
        return b;
    }

    /// <summary>A rounded tile with the agent's mark, used everywhere an agent is shown.</summary>
    public static FrameworkElement Badge(string agentId, double size)
    {
        var p = Core.AgentCatalog.Find(agentId);
        var key = p?.LogoKey ?? "";
        var color = p?.Color ?? "#8B949E";
        if (p is null)
        {
            var letter = new TextBlock
            {
                Text = agentId.Length > 0 ? agentId[..1].ToUpperInvariant() : "?",
                Foreground = (Brush)Application.Current.FindResource("Dim"),
                FontFamily = (FontFamily)Application.Current.FindResource("Mono"),
                FontSize = size * 0.5, FontWeight = FontWeights.Bold,
                HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center,
            };
            return Tile(size, letter, "#30363D");
        }
        var path = new Path { Data = Get(key), Fill = BrushFor(key, color), Stretch = Stretch.Uniform, Margin = new Thickness(size * 0.2) };
        return Tile(size, path, color);
    }

    private static Border Tile(double size, UIElement child, string accentHex)
    {
        var c = (Color)ColorConverter.ConvertFromString(accentHex);
        return new Border
        {
            Width = size, Height = size, CornerRadius = new CornerRadius(size * 0.22),
            Background = new SolidColorBrush(Color.FromRgb(0x16, 0x1B, 0x22)),
            BorderBrush = new SolidColorBrush(Color.FromArgb(0x66, c.R, c.G, c.B)),
            BorderThickness = new Thickness(1),
            Child = child,
            VerticalAlignment = VerticalAlignment.Center,
        };
    }

    private static Geometry Grok()
    {
        var ring = new CombinedGeometry(GeometryCombineMode.Exclude,
            new EllipseGeometry(new Point(12, 12), 10.5, 10.5), new EllipseGeometry(new Point(12, 12), 8.2, 8.2));
        var bar = Geometry.Parse("M 2.2 20.3 L 20.3 2.2 L 21.8 3.7 L 3.7 21.8 Z");
        return new CombinedGeometry(GeometryCombineMode.Union, ring, bar);
    }

    /// <summary>
    /// Rewrites compact SVG path data (".5.5", "-1-2", arc flags without separators) into the
    /// space-separated form WPF's path parser accepts.
    /// </summary>
    public static string Normalize(string d)
    {
        var sb = new StringBuilder(d.Length * 2);
        var cmd = ' ';
        var arg = 0;
        var i = 0;
        while (i < d.Length)
        {
            var c = d[i];
            if (char.IsLetter(c) && c != 'e' && c != 'E')
            {
                cmd = c; arg = 0;
                sb.Append(' ').Append(c).Append(' ');
                i++;
                continue;
            }
            if (c is ' ' or ',' or '\n' or '\r' or '\t') { i++; continue; }
            if (cmd is 'a' or 'A' && arg % 7 is 3 or 4 && c is '0' or '1')
            {
                sb.Append(c).Append(' ');
                arg++; i++;
                continue;
            }
            var start = i;
            if (c is '+' or '-') i++;
            var dot = false;
            while (i < d.Length && (char.IsDigit(d[i]) || (d[i] == '.' && !dot)))
            {
                if (d[i] == '.') dot = true;
                i++;
            }
            if (i < d.Length && d[i] is 'e' or 'E')
            {
                i++;
                if (i < d.Length && d[i] is '+' or '-') i++;
                while (i < d.Length && char.IsDigit(d[i])) i++;
            }
            if (i == start) { i++; continue; }
            var num = double.Parse(d.AsSpan(start, i - start), NumberStyles.Float, CultureInfo.InvariantCulture);
            sb.Append(num.ToString("R", CultureInfo.InvariantCulture)).Append(' ');
            arg++;
        }
        return sb.ToString().Trim();
    }
}
