let () = [1; 2; 3] |> List.map succ |> List.fold_left (+) 0 |> print_int; print_newline ()
let () = print_int @@ 1 + 2; print_newline ()
let () = print_endline @@ string_of_int @@ succ 41
let square x = x * x
let () = 5 |> square |> string_of_int |> print_endline
