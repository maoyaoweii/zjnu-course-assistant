using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;

// Build the calendar/book mark directly at each Windows icon size.
internal static class IconBuilder
{
    private static void RoundRect(Graphics g, Brush fill, float x, float y,
                                  float width, float height, float radius)
    {
        float d = 2 * radius;
        using (var path = new GraphicsPath())
        {
            path.AddArc(x, y, d, d, 180, 90);
            path.AddArc(x + width - d, y, d, d, 270, 90);
            path.AddArc(x + width - d, y + height - d, d, d, 0, 90);
            path.AddArc(x, y + height - d, d, d, 90, 90);
            path.CloseFigure();
            g.FillPath(fill, path);
        }
    }

    private static void Draw(Graphics g, int size)
    {
        bool small = size <= 24;
        g.SmoothingMode = SmoothingMode.AntiAlias;
        g.ScaleTransform(size / 256f, size / 256f);
        using (var ink = new LinearGradientBrush(
            new Point(30, 17), new Point(212, 240),
            Color.FromArgb(32, 85, 208), Color.FromArgb(0, 165, 149)))
        {
            ink.WrapMode = WrapMode.TileFlipXY;
            RoundRect(g, ink, 4, 4, 248, 248, 58);
            // Mirror the leaf across the spine, retaining the diagonal ink gradient.
            using (var leaf = new GraphicsPath())
            {
                int edge = small ? 120 : 123;
                leaf.AddBezier(36, 75, 36, 62, 89, 55, edge, 74);
                leaf.AddLine(edge, 74, edge, 193);
                leaf.AddBezier(edge, 193, 92, 177, 70, 180, 46, 184);
                leaf.AddBezier(46, 184, 39, 185, 36, 182, 36, 174);
                leaf.CloseFigure();
                g.FillPath(Brushes.White, leaf);
                using (var mirror = new Matrix(-1, 0, 0, 1, 256, 0))
                    leaf.Transform(mirror);
                g.FillPath(Brushes.White, leaf);
            }
            if (!small)
            {
                using (var line = new Pen(Color.FromArgb(210, 255, 255, 255), 9))
                {
                    line.StartCap = line.EndCap = LineCap.Round;
                    g.DrawBezier(line, 40, 201, 75, 194, 95, 197, 124, 210);
                    g.DrawBezier(line, 132, 210, 161, 197, 181, 194, 216, 201);
                }
            }
            foreach (int x in new[] { 78, 178 })
            {
                RoundRect(g, ink, x - 16, 47, 32, 45, 16);
                RoundRect(g, Brushes.White, x - 8, 39, 16, 44, 8);
            }
            foreach (int x in new[] { 56, 87 })
                foreach (int y in new[] { 105, 136 })
                    RoundRect(g, ink, x, y, 19, 19, 4);
            using (var tick = new Pen(ink, small ? 19 : 15))
            {
                tick.LineJoin = LineJoin.Round;
                tick.StartCap = tick.EndCap = LineCap.Round;
                g.DrawLines(tick, new[] { new Point(153, 132), new Point(169, 148),
                                          new Point(201, 111) });
            }
        }
    }

    private static byte[] Render(int size)
    {
        using (var bitmap = new Bitmap(size, size, PixelFormat.Format32bppArgb))
        using (var stream = new MemoryStream())
        {
            using (var g = Graphics.FromImage(bitmap))
                Draw(g, size);
            bitmap.Save(stream, ImageFormat.Png);
            return stream.ToArray();
        }
    }

    private static void Main(string[] args)
    {
        if (args.Length != 1)
            throw new ArgumentException("Usage: IconBuilder.exe <output.ico>");
        int[] sizes = { 16, 20, 24, 32, 40, 48, 64, 96, 128, 256 };
        using (var writer = new BinaryWriter(File.Create(args[0])))
        {
            writer.Write((ushort)0);
            writer.Write((ushort)1);
            writer.Write((ushort)sizes.Length);
            int offset = 6 + 16 * sizes.Length;
            var images = Array.ConvertAll(sizes, Render);
            for (int i = 0; i < sizes.Length; i++)
            {
                // ICO uses a zero byte to represent a 256-pixel dimension.
                byte dimension = (byte)(sizes[i] % 256);
                writer.Write(dimension);
                writer.Write(dimension);
                writer.Write((ushort)0);
                writer.Write((ushort)1);
                writer.Write((ushort)32);
                writer.Write(images[i].Length);
                writer.Write(offset);
                offset += images[i].Length;
            }
            foreach (byte[] image in images)
                writer.Write(image);
        }
    }
}
